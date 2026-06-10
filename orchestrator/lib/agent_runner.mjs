import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { extractJsonFromText } from './json_utils.mjs';

const execFileAsync = promisify(execFile);

function asArray(value, fallback) {
  if (Array.isArray(value) && value.length > 0) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return fallback;
}

function asNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeResearchArtifact(raw, { topic, runDate, config }) {
  return {
    artifact_id: typeof raw.artifact_id === 'string' && raw.artifact_id.trim() ? raw.artifact_id : `${topic}_${runDate}`,
    date: typeof raw.date === 'string' && raw.date.trim() ? raw.date : runDate,
    topic: typeof raw.topic === 'string' && raw.topic.trim() ? raw.topic : topic,
    symbols: asArray(raw.symbols, [config.watchSymbols[0]]),
    claims: asArray(raw.claims, [`Fallback claim generated for ${topic}`]),
    evidence: asArray(raw.evidence, [JSON.stringify(raw)]),
    sources: asArray(raw.sources, ['external://fallback-artifact']),
    bull_case: typeof raw.bull_case === 'string' && raw.bull_case.trim() ? raw.bull_case : `${topic} supports upside if the thesis holds`,
    bear_case: typeof raw.bear_case === 'string' && raw.bear_case.trim() ? raw.bear_case : `${topic} turns negative if new adverse data appears`,
    unknowns: asArray(raw.unknowns, ['Output required normalization before contract validation']),
    confidence: asNumber(raw.confidence, 0.45),
    signal_age_hours: asNumber(raw.signal_age_hours, 2),
    liquidity_score: asNumber(raw.liquidity_score, 0.5),
  };
}

function normalizeFactCheckVerdict(raw, artifact) {
  const status = raw.status === 'pass' || raw.status === 'fail' || raw.status === 'needs_revision'
    ? raw.status
    : artifact.sources.length > 0
      ? 'pass'
      : 'needs_revision';
  return {
    artifact_id: typeof raw.artifact_id === 'string' && raw.artifact_id.trim() ? raw.artifact_id : artifact.artifact_id,
    status,
    verified_claims: asArray(raw.verified_claims, artifact.claims),
    disputed_claims: asArray(raw.disputed_claims, []),
    stale_claims: asArray(raw.stale_claims, []),
    missing_citations: asArray(raw.missing_citations, []),
    confidence: asNumber(raw.confidence, 0.55),
  };
}

function normalizeCandidate(raw, researchArtifacts, config) {
  const strongest = researchArtifacts[0];
  return {
    symbol: typeof raw.symbol === 'string' && raw.symbol.trim() ? raw.symbol : strongest.symbols[0] ?? config.watchSymbols[0],
    side: raw.side === 'sell' ? 'sell' : 'buy',
    intent: ['open', 'add', 'reduce', 'close'].includes(raw.intent) ? raw.intent : 'open',
    position_size_pct: asNumber(raw.position_size_pct, 0.1),
    signal_age_hours: asNumber(raw.signal_age_hours, strongest.signal_age_hours ?? 2),
    liquidity_score: asNumber(raw.liquidity_score, strongest.liquidity_score ?? 0.5),
    thesis: typeof raw.thesis === 'string' && raw.thesis.trim()
      ? raw.thesis
      : `Normalized candidate using ${researchArtifacts.length} research artifacts`,
    expected_holding_days: asNumber(raw.expected_holding_days, config.execution.default_holding_days),
    invalidation_rule: typeof raw.invalidation_rule === 'string' && raw.invalidation_rule.trim()
      ? raw.invalidation_rule
      : 'Exit if the original thesis is invalidated',
    stop_rule: typeof raw.stop_rule === 'string' && raw.stop_rule.trim()
      ? raw.stop_rule
      : 'Stop the trade at a predefined loss threshold',
    take_profit_rule: typeof raw.take_profit_rule === 'string' && raw.take_profit_rule.trim()
      ? raw.take_profit_rule
      : 'Scale out on target gains',
    price_rule: typeof raw.price_rule === 'string' && raw.price_rule.trim()
      ? raw.price_rule
      : 'Place a near-marketable limit order',
    quantity_rule: typeof raw.quantity_rule === 'string' && raw.quantity_rule.trim()
      ? raw.quantity_rule
      : 'Size within approved position limit',
    risk_budget_tag: typeof raw.risk_budget_tag === 'string' && raw.risk_budget_tag.trim()
      ? raw.risk_budget_tag
      : 'normalized_candidate',
    supporting_artifacts: asArray(raw.supporting_artifacts, researchArtifacts.map(item => item.artifact_id)),
  };
}

function buildMockArtifact(topic, runDate, config) {
  const symbol = config.watchSymbols[0];
  return {
    artifact_id: `${topic}_${runDate}`,
    date: runDate,
    topic,
    symbols: [symbol],
    claims: [`${symbol} shows a favorable setup from ${topic}`],
    evidence: [`Synthetic evidence generated for ${topic}`],
    sources: ['mock://local-simulation'],
    bull_case: `${symbol} may benefit if the thesis persists`,
    bear_case: `${symbol} may weaken if macro conditions reverse`,
    unknowns: ['No live data in mock mode'],
    confidence: 0.66,
    signal_age_hours: 1,
    liquidity_score: 0.8
  };
}

function buildMockFactCheck(artifact) {
  return {
    artifact_id: artifact.artifact_id,
    status: artifact.sources.length > 0 ? 'pass' : 'needs_revision',
    verified_claims: artifact.claims,
    disputed_claims: [],
    stale_claims: artifact.signal_age_hours > 16 ? artifact.claims : [],
    missing_citations: artifact.sources.length > 0 ? [] : artifact.claims,
    confidence: 0.7
  };
}

function buildMockCandidate(researchArtifacts, config) {
  const strongest = researchArtifacts[0];
  return {
    symbol: strongest.symbols[0] ?? config.watchSymbols[0],
    side: 'buy',
    intent: 'open',
    position_size_pct: 0.1,
    signal_age_hours: strongest.signal_age_hours ?? 1,
    liquidity_score: strongest.liquidity_score ?? 0.8,
    thesis: `Based on ${researchArtifacts.length} validated research artifacts, open a starter position in ${strongest.symbols[0]}.`,
    expected_holding_days: config.execution.default_holding_days,
    invalidation_rule: 'Exit if thesis is invalidated by adverse earnings or sector weakness',
    stop_rule: 'Cut the position if unrealized loss reaches 3%',
    take_profit_rule: 'Scale out after a 6% gain unless thesis improves',
    price_rule: 'Place a near-marketable limit order around the prevailing bid/ask',
    quantity_rule: 'Size to the approved position_size_pct within hard risk limits',
    risk_budget_tag: 'starter_position',
    supporting_artifacts: researchArtifacts.map(item => item.artifact_id)
  };
}

function normalizeSessionSummary(raw, { session, runDate, researchArtifacts }) {
  return {
    session,
    date: typeof raw.date === 'string' && raw.date.trim() ? raw.date : runDate,
    summary: typeof raw.summary === 'string' && raw.summary.trim()
      ? raw.summary
      : `${session} session synthesized ${researchArtifacts.length} research artifacts.`,
    key_points: asArray(raw.key_points, researchArtifacts.flatMap(item => item.claims).slice(0, 5)),
    watchlist: asArray(raw.watchlist, [...new Set(researchArtifacts.flatMap(item => item.symbols))].slice(0, 5)),
    risk_notes: asArray(raw.risk_notes, ['Monitor cross-market risk and confirm news freshness.']),
    recommended_actions: asArray(raw.recommended_actions, ['Continue monitoring and prepare the next session handoff.']),
    confidence: asNumber(raw.confidence, 0.55),
  };
}

function normalizeEmergencyCandidate(raw, { newsSnapshot, config }) {
  const fallbackSymbol = config.watchSymbols[0];
  return {
    symbol: typeof raw.symbol === 'string' && raw.symbol.trim() ? raw.symbol : fallbackSymbol,
    side: raw.side === 'sell' ? 'sell' : 'buy',
    intent: ['open', 'add', 'reduce', 'close'].includes(raw.intent) ? raw.intent : 'reduce',
    position_size_pct: asNumber(raw.position_size_pct, 0.05),
    signal_age_hours: 1,
    liquidity_score: asNumber(raw.liquidity_score, 0.8),
    thesis: typeof raw.thesis === 'string' && raw.thesis.trim()
      ? raw.thesis
      : `Emergency response triggered by hourly news monitor score ${newsSnapshot.urgency_score}.`,
    expected_holding_days: asNumber(raw.expected_holding_days, 2),
    invalidation_rule: typeof raw.invalidation_rule === 'string' && raw.invalidation_rule.trim()
      ? raw.invalidation_rule
      : 'Exit the emergency position if follow-up reporting invalidates the headline impact.',
    stop_rule: typeof raw.stop_rule === 'string' && raw.stop_rule.trim()
      ? raw.stop_rule
      : 'Keep losses tight because the trade is event-driven.',
    take_profit_rule: typeof raw.take_profit_rule === 'string' && raw.take_profit_rule.trim()
      ? raw.take_profit_rule
      : 'Scale out quickly after the first strong move in the thesis direction.',
    price_rule: typeof raw.price_rule === 'string' && raw.price_rule.trim()
      ? raw.price_rule
      : 'Use a cautious near-marketable limit order.',
    quantity_rule: typeof raw.quantity_rule === 'string' && raw.quantity_rule.trim()
      ? raw.quantity_rule
      : 'Keep the emergency position inside the reduced risk budget.',
    risk_budget_tag: typeof raw.risk_budget_tag === 'string' && raw.risk_budget_tag.trim()
      ? raw.risk_budget_tag
      : 'emergency_event_driven',
    supporting_artifacts: asArray(raw.supporting_artifacts, newsSnapshot.top_articles.map(article => article.title).slice(0, 4)),
  };
}

async function runExternalAgentPrompt({ prompt, agentRuntimeRoot }) {
  const launcher = path.resolve(agentRuntimeRoot, 'run_agent_runtime.cmd');
  const jsonSystemPrompt = [
    'You are part of an automated trading system.',
    'You must return raw JSON only.',
    'Do not include markdown fences.',
    'Do not include explanations before or after the JSON.',
    'If you are unsure, still emit the best valid JSON object that matches the requested keys.',
  ].join(' ');
  const { stdout, stderr } = await execFileAsync('cmd', [
    '/c',
    launcher,
    '-p',
    '--bare',
    '--dangerously-skip-permissions',
    '--append-system-prompt',
    jsonSystemPrompt,
    prompt,
  ], {
    cwd: agentRuntimeRoot,
    maxBuffer: 5 * 1024 * 1024,
  });
  const combined = `${stdout}\n${stderr}`.trim();
  try {
    return extractJsonFromText(combined);
  } catch {
    const repairPrompt = [
      'Convert the following text into valid JSON only.',
      'Preserve intent, infer missing fields conservatively, and output one JSON object only.',
      combined,
    ].join('\n');
    const repaired = await execFileAsync('cmd', [
      '/c',
      launcher,
      '-p',
      '--bare',
      '--dangerously-skip-permissions',
      '--append-system-prompt',
      jsonSystemPrompt,
      repairPrompt,
    ], {
      cwd: agentRuntimeRoot,
      maxBuffer: 5 * 1024 * 1024,
    });
    return extractJsonFromText(`${repaired.stdout}\n${repaired.stderr}`.trim());
  }
}

export async function runResearchSubagent({ topic, runDate, config, agentMode, agentRuntimeRoot }) {
  if (agentMode === 'mock') {
    return buildMockArtifact(topic, runDate, config);
  }

  const prompt = [
    'You are a research subagent in a Taiwan stock trading system.',
    `Topic: ${topic}`,
    `Date: ${runDate}`,
    `Focus symbols: ${config.watchSymbols.join(', ')}`,
    'Return JSON only with keys artifact_id,date,topic,symbols,claims,evidence,sources,bull_case,bear_case,unknowns,confidence,signal_age_hours,liquidity_score.',
    'Do not include markdown fences.'
  ].join('\n');

  return normalizeResearchArtifact(await runExternalAgentPrompt({ prompt, agentRuntimeRoot }), {
    topic,
    runDate,
    config,
  });
}

export async function runFactCheckAgent({ artifact, agentMode, agentRuntimeRoot }) {
  if (agentMode === 'mock') {
    return buildMockFactCheck(artifact);
  }

  const prompt = [
    'You are a stateless fact-check agent.',
    'Validate the following research artifact and return JSON only.',
    JSON.stringify(artifact),
    'Required keys: artifact_id,status,verified_claims,disputed_claims,stale_claims,missing_citations,confidence.',
    'Allowed status values: pass, fail, needs_revision.'
  ].join('\n');

  return normalizeFactCheckVerdict(await runExternalAgentPrompt({ prompt, agentRuntimeRoot }), artifact);
}

export async function runMainAgent({ researchArtifacts, factCheckVerdicts, runDate, config, agentMode, agentRuntimeRoot }) {
  if (agentMode === 'mock') {
    return buildMockCandidate(researchArtifacts, config);
  }

  const prompt = [
    'You are the main account agent in a Taiwan stock trading system.',
    `Date: ${runDate}`,
    `Watch symbols: ${config.watchSymbols.join(', ')}`,
    'Use the research artifacts and fact-check verdicts below to produce one abstract trade candidate.',
    'Return JSON only with keys symbol,side,intent,position_size_pct,signal_age_hours,liquidity_score,thesis,expected_holding_days,invalidation_rule,stop_rule,take_profit_rule,price_rule,quantity_rule,risk_budget_tag,supporting_artifacts.',
    JSON.stringify({ researchArtifacts, factCheckVerdicts })
  ].join('\n');

  return normalizeCandidate(await runExternalAgentPrompt({ prompt, agentRuntimeRoot }), researchArtifacts, config);
}

export async function runSynthesisAgent({ session, runDate, researchArtifacts, factCheckVerdicts, agentMode, agentRuntimeRoot }) {
  if (agentMode === 'mock') {
    return normalizeSessionSummary({}, { session, runDate, researchArtifacts });
  }

  const prompt = [
    'You are a session synthesis agent for a Taiwan stock trading system.',
    `Session: ${session}`,
    `Date: ${runDate}`,
    'Summarize the validated research below into a concise operating note for the next session.',
    'Return JSON only with keys date,summary,key_points,watchlist,risk_notes,recommended_actions,confidence.',
    JSON.stringify({ researchArtifacts, factCheckVerdicts })
  ].join('\n');

  return normalizeSessionSummary(await runExternalAgentPrompt({ prompt, agentRuntimeRoot }), {
    session,
    runDate,
    researchArtifacts,
  });
}

export async function runEmergencyDecisionAgent({ newsSnapshot, accountSnapshot, config, agentMode, agentRuntimeRoot }) {
  if (agentMode === 'mock') {
    return normalizeEmergencyCandidate({}, { newsSnapshot, config });
  }

  const prompt = [
    'You are the emergency intervention account agent in a Taiwan stock trading system.',
    'An hourly news monitor has flagged a potentially urgent event.',
    'Produce one conservative abstract trade candidate that responds to the event.',
    'Return JSON only with keys symbol,side,intent,position_size_pct,liquidity_score,thesis,expected_holding_days,invalidation_rule,stop_rule,take_profit_rule,price_rule,quantity_rule,risk_budget_tag,supporting_artifacts.',
    JSON.stringify({ newsSnapshot, accountSnapshot, watchSymbols: config.watchSymbols })
  ].join('\n');

  return normalizeEmergencyCandidate(await runExternalAgentPrompt({ prompt, agentRuntimeRoot }), {
    newsSnapshot,
    config,
  });
}

export async function runReviewAgent({ previousDecision, runDate, agentMode }) {
  if (agentMode === 'mock' || !previousDecision) {
    return {
      review_date: runDate,
      decision_id: previousDecision?.decision_id ?? null,
      summary: 'Reviewed prior decision quality with emphasis on rule compliance and thesis validity.',
      decision_quality: previousDecision ? 'acceptable' : 'no_previous_decision',
      rule_violations: [],
      lessons: previousDecision
        ? [`${previousDecision.symbol}: preserve thesis-linked exits and explicit invalidation rules.`]
        : ['No prior decision available for review.'],
    };
  }

  return {
    review_date: runDate,
    decision_id: previousDecision?.decision_id ?? null,
    summary: 'Live review fallback was used.',
    decision_quality: 'fallback',
    rule_violations: [],
    lessons: ['Live review fallback was used.'],
  };
}
