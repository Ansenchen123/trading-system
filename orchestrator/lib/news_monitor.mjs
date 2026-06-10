import path from 'node:path';
import { appendJsonLine, ensureDir, isoDate, readJson, writeJson } from './fs_utils.mjs';

function decodeXml(value) {
  return String(value ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractTag(block, tagName) {
  const match = block.match(new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i'));
  return decodeXml(match?.[1] ?? '');
}

function parseRss(xml, feedUrl) {
  const items = [];
  const matches = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  for (const block of matches) {
    const title = extractTag(block, 'title');
    const link = extractTag(block, 'link');
    const pubDate = extractTag(block, 'pubDate');
    const description = extractTag(block, 'description');
    if (!title && !description) continue;
    items.push({
      title,
      link,
      published_at: pubDate || null,
      origin: feedUrl,
      description: description.replace(/\s+/g, ' ').trim(),
    });
  }
  return items;
}

function scoreHeadline(text, keywords) {
  const lower = text.toLowerCase();
  let score = 0;
  for (const keyword of keywords) {
    if (lower.includes(keyword.toLowerCase())) {
      score += 2;
    }
  }
  if (/\b(taiwan|tsmc|semiconductor|chip|federal reserve|boj|fed)\b/i.test(text)) {
    score += 2;
  }
  if (/\b(war|earthquake|sanction|bankruptcy|default|missile|tariff)\b/i.test(text)) {
    score += 3;
  }
  return score;
}

function dedupeArticles(articles) {
  const seen = new Set();
  const output = [];
  for (const article of articles) {
    const key = `${article.title}|${article.link}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(article);
  }
  return output;
}

export async function fetchNewsSnapshot({ rootDir, config, now = new Date() }) {
  const allArticles = [];
  const feedErrors = [];
  for (const feedUrl of config.system.newsFeeds ?? []) {
    try {
      const response = await fetch(feedUrl, {
        headers: {
          'user-agent': 'FinanceFelixNewsMonitor/1.0',
          'accept': 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
        },
      });
      if (!response.ok) {
        feedErrors.push({ feed: feedUrl, status: response.status });
        continue;
      }
      const xml = await response.text();
      allArticles.push(...parseRss(xml, feedUrl));
    } catch (error) {
      feedErrors.push({ feed: feedUrl, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const articles = dedupeArticles(allArticles).slice(0, 30);
  const scored = articles.map(article => ({
    ...article,
    urgency_score: scoreHeadline(`${article.title} ${article.description}`, config.system.emergencyKeywords ?? []),
  }));
  scored.sort((left, right) => right.urgency_score - left.urgency_score);

  const topArticles = scored.slice(0, 8);
  const totalUrgency = topArticles.reduce((sum, article) => sum + article.urgency_score, 0);
  const strongest = topArticles[0]?.urgency_score ?? 0;
  const urgent = strongest >= Number(config.system.emergencyThreshold ?? 7);

  const summary = topArticles.length > 0
    ? topArticles.map(article => `- ${article.title}`).join('\n')
    : 'No fresh articles were collected from configured feeds.';

  const snapshot = {
    checked_at: now.toISOString(),
    run_date: isoDate(now),
    urgent,
    urgency_score: strongest,
    total_urgency: totalUrgency,
    summary,
    top_articles: topArticles,
    feed_errors: feedErrors,
  };

  const runRoot = path.join(rootDir, 'runs', snapshot.run_date);
  const newsDir = path.join(runRoot, 'news');
  ensureDir(newsDir);
  const stamp = snapshot.checked_at.replace(/[:.]/g, '-');
  const snapshotPath = path.join(newsDir, `news_${stamp}.json`);
  writeJson(snapshotPath, snapshot);
  appendJsonLine(path.join(rootDir, 'state', 'system_events.jsonl'), {
    timestamp: snapshot.checked_at,
    stage: 'news_checked',
    urgent: snapshot.urgent,
    urgency_score: snapshot.urgency_score,
    snapshot_path: snapshotPath,
  });

  const monitorPath = path.join(rootDir, 'state', 'news_monitor.json');
  const current = readJson(monitorPath, {});
  writeJson(monitorPath, {
    ...current,
    last_checked_at: snapshot.checked_at,
    last_snapshot_path: snapshotPath,
    urgent: snapshot.urgent,
    urgency_score: snapshot.urgency_score,
    top_articles: snapshot.top_articles,
    summary: snapshot.summary,
    feed_errors: snapshot.feed_errors,
  });

  return { snapshot, snapshotPath };
}
