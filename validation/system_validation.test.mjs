import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const sourceTradingSystem = projectRoot;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => {
        if (error) {
          reject(error);
          return;
        }
        resolve(address.port);
      });
    });
    server.on('error', reject);
  });
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function makeWorkspace() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trading-system-validation-'));
  const repoRoot = path.join(tempRoot, 'repo');
  const tradingSystemRoot = path.join(repoRoot, 'trading-system');
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.cpSync(sourceTradingSystem, tradingSystemRoot, { recursive: true });

  fs.rmSync(path.join(tradingSystemRoot, 'runs'), { recursive: true, force: true });
  fs.rmSync(path.join(tradingSystemRoot, 'state'), { recursive: true, force: true });
  fs.rmSync(path.join(tradingSystemRoot, 'memory'), { recursive: true, force: true });

  fs.mkdirSync(path.join(repoRoot, 'agent_runtime'), { recursive: true });
  fs.mkdirSync(path.join(tradingSystemRoot, 'runs'), { recursive: true });
  fs.mkdirSync(path.join(tradingSystemRoot, 'state', 'broker_runtime'), { recursive: true });
  fs.mkdirSync(path.join(tradingSystemRoot, 'memory'), { recursive: true });

  writeJson(path.join(tradingSystemRoot, 'state', 'broker_env.json'), {
    active_env: 'test',
    allowed_envs: ['paper', 'test', 'live'],
  });
  writeJson(path.join(tradingSystemRoot, 'state', 'kill_switch.json'), {
    enabled: false,
    reason: '',
    updated_at: null,
  });
  writeJson(path.join(tradingSystemRoot, 'state', 'account_state.json'), {
    as_of: null,
    cash: 1000000,
    equity: 1000000,
    realized_pnl: 0,
    unrealized_pnl: 0,
    positions: [],
    open_orders: [],
  });
  writeJson(path.join(tradingSystemRoot, 'state', 'risk_state.json'), {
    as_of: null,
    daily_loss_pct: 0,
    new_risk_used_pct: 0,
    order_count_today: 0,
    blocked_symbols: [],
    live_account_whitelist: [],
  });
  writeJson(path.join(tradingSystemRoot, 'state', 'news_monitor.json'), {
    last_checked_at: null,
    last_snapshot_path: null,
    urgent: false,
    urgency_score: 0,
    top_articles: [],
    summary: '',
    feed_errors: [],
  });
  writeJson(path.join(tradingSystemRoot, 'state', 'system_status.json'), {
    status: 'stopped',
    started_at: null,
    current_time: null,
    current_session: null,
    next_session: null,
    active_task: null,
    last_task_result: null,
    session_runs: {},
    news_monitor: {
      last_checked_at: null,
      urgent: false,
      urgency_score: 0,
      last_snapshot_path: null,
      last_emergency_at: null,
    },
    managed_services: {
      broker: {
        enabled: true,
        status: 'stopped',
        pid: null,
      },
    },
  });
  fs.writeFileSync(path.join(tradingSystemRoot, 'state', 'system_events.jsonl'), '', 'utf8');
  fs.writeFileSync(path.join(tradingSystemRoot, 'memory', 'strategy_memory.md'), [
    '# Strategy Memory',
    '',
    '## Principles',
    '',
    '- Preserve only reusable strategy lessons, not raw daily logs.',
  ].join('\n'), 'utf8');

  return {
    tempRoot,
    repoRoot,
    tradingSystemRoot,
    cleanup() {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    },
  };
}

function spawnProcess(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  const exitPromise = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', code => {
      resolve({ code, stdout, stderr });
    });
  });
  child.stdout.on('data', chunk => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', chunk => {
    stderr += chunk.toString();
  });
  return {
    child,
    result() {
      return exitPromise;
    },
  };
}

async function waitForUrl(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch {
      // keep polling
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function terminateProcess(processHandle) {
  if (processHandle.child.exitCode !== null) {
    await processHandle.result();
    return;
  }

  if (process.platform === 'win32') {
    const killer = spawnProcess('taskkill', ['/PID', String(processHandle.child.pid), '/T', '/F'], {
      cwd: projectRoot,
      env: process.env,
    });
    await killer.result();
  } else {
    processHandle.child.kill('SIGKILL');
  }

  await Promise.race([
    processHandle.result(),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out terminating pid ${processHandle.child.pid}`)), 5000)),
  ]);
}

async function startBrokerService(workspace) {
  const port = await getFreePort();
  const processHandle = spawnProcess('python', ['-m', 'broker_service.app'], {
    cwd: workspace.tradingSystemRoot,
    env: {
      ...process.env,
      PYTHONPATH: workspace.tradingSystemRoot,
      BROKER_SERVICE_PORT: String(port),
    },
  });
  await waitForUrl(`http://127.0.0.1:${port}/health`);
  return {
    port,
    ...processHandle,
    async stop() {
      await terminateProcess(processHandle);
    },
  };
}

async function startDashboard(workspace) {
  const port = await getFreePort();
  const processHandle = spawnProcess('node', ['dashboard/server.mjs'], {
    cwd: workspace.tradingSystemRoot,
    env: {
      ...process.env,
      DASHBOARD_PORT: String(port),
    },
  });
  await waitForUrl(`http://127.0.0.1:${port}/api/overview`);
  return {
    port,
    ...processHandle,
    async stop() {
      await terminateProcess(processHandle);
    },
  };
}

async function runNodeScript(workspace, args) {
  const processHandle = spawnProcess('node', args, {
    cwd: workspace.tradingSystemRoot,
    env: process.env,
  });
  const result = await processHandle.result();
  assert.equal(result.code, 0, `node ${args.join(' ')} failed\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`);
  return result;
}

async function httpJson(method, url, payload = null) {
  const response = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: payload === null ? undefined : JSON.stringify(payload),
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : null;
  return { status: response.status, json };
}

function makeDecision(overrides = {}) {
  return {
    decision_id: 'validation_decision',
    env: 'test',
    market: 'tw_stock',
    instrument_type: 'regular_lot',
    symbol: '2330',
    side: 'buy',
    intent: 'open',
    order_style: 'limit',
    price_rule: 'limit near last price',
    quantity_rule: 'starter position',
    thesis: 'validation thesis',
    expected_holding_days: 5,
    invalidation_rule: 'invalidate if thesis breaks',
    stop_rule: 'stop at -3%',
    take_profit_rule: 'take profit at +6%',
    risk_budget_tag: 'validation',
    supporting_artifacts: ['artifact_1'],
    risk_verdict: 'approved',
    approved_at: '2026-04-16T00:00:00Z',
    ...overrides,
  };
}

test('mock daily cycle produces the expected artifact chain end to end', async () => {
  const workspace = makeWorkspace();
  let broker = null;
  try {
    broker = await startBrokerService(workspace);

    const runDate = '2026-04-20';
    await runNodeScript(workspace, [
      'orchestrator/run_daily_cycle.mjs',
      '--date', runDate,
      '--agent-mode', 'mock',
      '--broker-url', `http://127.0.0.1:${broker.port}`,
      '--env', 'test',
    ]);

    const runRoot = path.join(workspace.tradingSystemRoot, 'runs', runDate);
    assert.equal(fs.readdirSync(path.join(runRoot, 'research')).filter(name => name.endsWith('.json')).length, 6);
    assert.equal(fs.readdirSync(path.join(runRoot, 'fact_checks')).filter(name => name.endsWith('.json')).length, 6);
    assert.ok(fs.existsSync(path.join(runRoot, 'decisions', 'candidate.json')));
    assert.equal(fs.readdirSync(path.join(runRoot, 'executions')).filter(name => name.endsWith('.json')).length, 1);
    assert.ok(fs.existsSync(path.join(runRoot, 'review', `review_${runDate}.json`)));
    assert.ok(fs.existsSync(path.join(runRoot, 'summary.md')));

    const summary = fs.readFileSync(path.join(runRoot, 'summary.md'), 'utf8');
    assert.match(summary, /Execution status: filled/);

    const memory = fs.readFileSync(path.join(workspace.tradingSystemRoot, 'memory', 'strategy_memory.md'), 'utf8');
    assert.match(memory, /Decision: decision_2026-04-20_/);

    const positions = await httpJson('GET', `http://127.0.0.1:${broker.port}/v1/positions`);
    assert.equal(positions.status, 200);
    assert.equal(positions.json.positions.length, 1);
    assert.equal(positions.json.positions[0].symbol, '2330');

    const riskState = JSON.parse(fs.readFileSync(path.join(workspace.tradingSystemRoot, 'state', 'risk_state.json'), 'utf8'));
    assert.equal(riskState.order_count_today, 1);
    assert.equal(riskState.new_risk_used_pct, 0.1);
  } finally {
    if (broker) {
      await broker.stop();
    }
    workspace.cleanup();
  }
});

test('analysis cycle writes session outputs and night handoff memory independently', async () => {
  const workspace = makeWorkspace();
  try {
    const runDate = '2026-04-21';
    await runNodeScript(workspace, [
      'orchestrator/run_analysis_cycle.mjs',
      '--date', runDate,
      '--session', 'night',
      '--agent-mode', 'mock',
    ]);

    const analysisJsonPath = path.join(workspace.tradingSystemRoot, 'runs', runDate, 'analysis', 'night.json');
    const analysisMdPath = path.join(workspace.tradingSystemRoot, 'runs', runDate, 'analysis', 'night.md');
    assert.ok(fs.existsSync(analysisJsonPath));
    assert.ok(fs.existsSync(analysisMdPath));

    const analysis = JSON.parse(fs.readFileSync(analysisJsonPath, 'utf8'));
    assert.equal(analysis.session, 'night');
    assert.ok(Array.isArray(analysis.recommended_actions));
    assert.ok(analysis.recommended_actions.length > 0);

    const memory = fs.readFileSync(path.join(workspace.tradingSystemRoot, 'memory', 'strategy_memory.md'), 'utf8');
    assert.match(memory, /2026-04-21 night handoff/);
  } finally {
    workspace.cleanup();
  }
});

test('emergency cycle skips when the latest snapshot is not urgent and executes when it is urgent', async () => {
  const workspace = makeWorkspace();
  let broker = null;
  try {
    const skipResult = await runNodeScript(workspace, [
      'orchestrator/run_emergency_cycle.mjs',
      '--date', '2026-04-22',
      '--agent-mode', 'mock',
    ]);
    assert.match(skipResult.stdout, /"status": "skipped"/);

    broker = await startBrokerService(workspace);

    const urgentSnapshotPath = path.join(workspace.tradingSystemRoot, 'state', 'urgent_news.json');
    writeJson(urgentSnapshotPath, {
      checked_at: '2026-04-22T02:00:00.000Z',
      run_date: '2026-04-22',
      urgent: true,
      urgency_score: 9,
      total_urgency: 15,
      summary: '- urgent headline',
      top_articles: [
        {
          title: 'Taiwan semiconductor tariff shock',
          link: 'https://example.com/article',
          published_at: 'Tue, 22 Apr 2026 02:00:00 GMT',
          origin: 'mock://feed',
          description: 'urgent event',
          urgency_score: 9,
        },
      ],
      feed_errors: [],
    });

    await runNodeScript(workspace, [
      'orchestrator/run_emergency_cycle.mjs',
      '--date', '2026-04-22',
      '--agent-mode', 'mock',
      '--broker-url', `http://127.0.0.1:${broker.port}`,
      '--env', 'test',
      '--news-file', urgentSnapshotPath,
    ]);

    const emergencyDir = path.join(workspace.tradingSystemRoot, 'runs', '2026-04-22', 'emergency');
    const emergencyFiles = fs.readdirSync(emergencyDir).filter(name => name.endsWith('.json'));
    assert.ok(emergencyFiles.some(name => name.startsWith('candidate_')));
    const emergencyPayloads = emergencyFiles.map(name => JSON.parse(fs.readFileSync(path.join(emergencyDir, name), 'utf8')));
    assert.ok(emergencyPayloads.some(payload => payload.execution?.status === 'filled'));

    const riskState = JSON.parse(fs.readFileSync(path.join(workspace.tradingSystemRoot, 'state', 'risk_state.json'), 'utf8'));
    assert.equal(riskState.order_count_today, 1);
  } finally {
    if (broker) {
      await broker.stop();
    }
    workspace.cleanup();
  }
});

test('broker service enforces env switching, duplicate guard, kill switch, and live trading guardrails', async () => {
  const workspace = makeWorkspace();
  let broker = null;
  try {
    broker = await startBrokerService(workspace);

    const baseUrl = `http://127.0.0.1:${broker.port}`;
    const health = await httpJson('GET', `${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.json.active_env, 'test');

    const switchEnv = await httpJson('POST', `${baseUrl}/v1/admin/env`, { active_env: 'paper' });
    assert.equal(switchEnv.status, 200);
    assert.equal(switchEnv.json.active_env, 'paper');

    const mismatch = await httpJson('POST', `${baseUrl}/v1/decisions/execute`, makeDecision({ env: 'test' }));
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.json.error, 'env_mismatch');

    await httpJson('POST', `${baseUrl}/v1/admin/env`, { active_env: 'test' });
    const first = await httpJson('POST', `${baseUrl}/v1/decisions/execute`, makeDecision());
    const second = await httpJson('POST', `${baseUrl}/v1/decisions/execute`, makeDecision());
    assert.equal(first.status, 200);
    assert.equal(first.json.status, 'filled');
    assert.equal(second.status, 200);
    assert.equal(second.json.status, 'duplicate_rejected');

    await httpJson('POST', `${baseUrl}/v1/admin/kill-switch`, {
      enabled: true,
      reason: 'validation block',
      updated_at: '2026-04-16T00:00:01Z',
    });
    const blocked = await httpJson('POST', `${baseUrl}/v1/decisions/execute`, makeDecision({ decision_id: 'blocked_validation_decision' }));
    assert.equal(blocked.status, 409);
    assert.equal(blocked.json.error, 'kill_switch_enabled');

    await httpJson('POST', `${baseUrl}/v1/admin/kill-switch`, {
      enabled: false,
      reason: '',
      updated_at: '2026-04-16T00:00:02Z',
    });
    await httpJson('POST', `${baseUrl}/v1/admin/env`, { active_env: 'live' });
    const liveBlocked = await httpJson('POST', `${baseUrl}/v1/decisions/execute`, makeDecision({
      decision_id: 'live_validation_decision',
      env: 'live',
    }));
    assert.equal(liveBlocked.status, 409);
    assert.equal(liveBlocked.json.error, 'live_account_not_whitelisted');
  } finally {
    if (broker) {
      await broker.stop();
    }
    workspace.cleanup();
  }
});

test('news monitor converts RSS feeds into persisted urgent snapshots', async () => {
  const workspace = makeWorkspace();
  try {
    const { fetchNewsSnapshot } = await import(
      pathToFileURL(path.join(workspace.tradingSystemRoot, 'orchestrator', 'lib', 'news_monitor.mjs')).href
    );
    const rssPayload = [
      '<rss><channel>',
      '<item>',
      '<title>Taiwan semiconductor tariff shock</title>',
      '<link>https://example.com/1</link>',
      '<pubDate>Tue, 22 Apr 2026 02:00:00 GMT</pubDate>',
      '<description>Major tariff change for chip exports</description>',
      '</item>',
      '</channel></rss>',
    ].join('');

    const originalFetch = global.fetch;
    global.fetch = async () => ({
      ok: true,
      text: async () => rssPayload,
    });

    try {
      const config = JSON.parse(fs.readFileSync(path.join(workspace.tradingSystemRoot, 'config', 'defaults.json'), 'utf8'));
      config.system.newsFeeds = ['https://mock-feed.local/rss'];
      const { snapshot, snapshotPath } = await fetchNewsSnapshot({
        rootDir: workspace.tradingSystemRoot,
        config,
        now: new Date('2026-04-22T02:00:00.000Z'),
      });

      assert.equal(snapshot.urgent, true);
      assert.ok(snapshot.urgency_score >= config.system.emergencyThreshold);
      assert.ok(fs.existsSync(snapshotPath));

      const persisted = JSON.parse(fs.readFileSync(path.join(workspace.tradingSystemRoot, 'state', 'news_monitor.json'), 'utf8'));
      assert.equal(persisted.urgent, true);
      assert.equal(persisted.top_articles.length, 1);
    } finally {
      global.fetch = originalFetch;
    }
  } finally {
    workspace.cleanup();
  }
});

test('dashboard API can read seeded run outputs without control mode enabled', async () => {
  const workspace = makeWorkspace();
  let broker = null;
  let dashboard = null;
  try {
    broker = await startBrokerService(workspace);

    const runDate = '2026-04-23';
    await runNodeScript(workspace, [
      'orchestrator/run_daily_cycle.mjs',
      '--date', runDate,
      '--agent-mode', 'mock',
      '--broker-url', `http://127.0.0.1:${broker.port}`,
      '--env', 'test',
    ]);

    dashboard = await startDashboard(workspace);

    const overviewResponse = await fetch(`http://127.0.0.1:${dashboard.port}/api/overview`);
    const overview = await overviewResponse.json();
    assert.equal(overview.latest_run, runDate);
    assert.ok(Array.isArray(overview.runs));
    assert.ok(Array.isArray(overview.agent_map));

    const runResponse = await fetch(`http://127.0.0.1:${dashboard.port}/api/run/${runDate}`);
    const runPayload = await runResponse.json();
    assert.equal(runPayload.run_date, runDate);
    assert.equal(runPayload.research.length, 6);
    assert.equal(runPayload.fact_checks.length, 6);
    assert.equal(runPayload.executions.length, 1);
  } finally {
    if (dashboard) {
      await dashboard.stop();
    }
    if (broker) {
      await broker.stop();
    }
    workspace.cleanup();
  }
});
