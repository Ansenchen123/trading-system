import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dashboardDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(dashboardDir, '..');
const publicDir = path.join(dashboardDir, 'public');
const runsDir = path.join(rootDir, 'runs');
const stateDir = path.join(rootDir, 'state');
const memoryPath = path.join(rootDir, 'memory', 'strategy_memory.md');
const systemStatusPath = path.join(stateDir, 'system_status.json');
const newsMonitorPath = path.join(stateDir, 'news_monitor.json');
const systemEventsPath = path.join(stateDir, 'system_events.jsonl');

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function sendText(res, status, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': contentType });
  res.end(body);
}

function readJson(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function latestByFile(entries = []) {
  return [...entries].sort((left, right) => String(right.file).localeCompare(String(left.file)))[0] ?? null;
}

function basenameSafe(filePath) {
  return filePath ? path.basename(filePath) : null;
}

function readBrokerRuntimeState(envName) {
  const runtimeDir = path.join(stateDir, 'broker_runtime', envName ?? 'test');
  return {
    account: readJson(path.join(runtimeDir, 'account.json'), null),
    positions: readJson(path.join(runtimeDir, 'positions.json'), []),
  };
}

function readJsonLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      try {
        return JSON.parse(line);
      } catch {
        return { stage: 'invalid_event', raw: line };
      }
    });
}

function listRuns() {
  if (!fs.existsSync(runsDir)) return [];
  return fs
    .readdirSync(runsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
    .reverse();
}

function loadRun(runDate) {
  const runRoot = path.join(runsDir, runDate);
  if (!fs.existsSync(runRoot)) return null;

  const loadDirJson = relativeDir => {
    const dirPath = path.join(runRoot, relativeDir);
    if (!fs.existsSync(dirPath)) return [];
    return fs
      .readdirSync(dirPath)
      .filter(file => file.endsWith('.json'))
      .sort()
      .map(file => ({
        file,
        path: path.join(dirPath, file),
        data: readJson(path.join(dirPath, file)),
      }));
  };

  return {
    run_date: runDate,
    summary: fs.existsSync(path.join(runRoot, 'summary.md'))
      ? fs.readFileSync(path.join(runRoot, 'summary.md'), 'utf8')
      : '',
    events: readJsonLines(path.join(runRoot, 'events.jsonl')),
    research: loadDirJson('research'),
    fact_checks: loadDirJson('fact_checks'),
    decisions: loadDirJson('decisions'),
    executions: loadDirJson('executions'),
    review: loadDirJson('review'),
    analysis: loadDirJson('analysis'),
    emergency: loadDirJson('emergency'),
    news: loadDirJson('news'),
    snapshots: loadDirJson('snapshots'),
  };
}

function loadOverview() {
  const runs = listRuns();
  const latest = runs[0] ?? null;
  const latestRun = latest ? loadRun(latest) : null;
  const systemStatus = readJson(systemStatusPath);
  const newsMonitor = readJson(newsMonitorPath);
  const brokerEnv = readJson(path.join(stateDir, 'broker_env.json'));
  const brokerRuntime = readBrokerRuntimeState(brokerEnv?.active_env ?? 'test');
  const latestDecision = latestByFile(latestRun?.decisions)?.data ?? null;
  const latestExecution = latestByFile(latestRun?.executions)?.data ?? null;
  const latestReview = latestByFile(latestRun?.review)?.data ?? null;
  const latestAnalysis = latestRun?.analysis?.map(item => item.data) ?? [];
  const latestNews = latestByFile(latestRun?.news)?.data ?? null;
  const latestRunSnapshot = latestByFile(latestRun?.snapshots)?.data ?? null;
  return {
    runs,
    latest_run: latest,
    broker_env: brokerEnv,
    kill_switch: readJson(path.join(stateDir, 'kill_switch.json')),
    account_state: readJson(path.join(stateDir, 'account_state.json')),
    risk_state: readJson(path.join(stateDir, 'risk_state.json')),
    current_broker_account: brokerRuntime.account,
    current_broker_positions: brokerRuntime.positions,
    trade_records: listTradeRecords(),
    system_status: systemStatus,
    news_monitor: newsMonitor,
    system_events: readJsonLines(systemEventsPath).slice(-50),
    latest_run_snapshot: latestRunSnapshot,
    agent_map: buildAgentMap({
      latestRun,
      systemStatus,
      newsMonitor,
      latestDecision,
      latestExecution,
      latestReview,
      latestAnalysis,
      latestNews,
      latestRunSnapshot,
    }),
    memory_excerpt: fs.existsSync(memoryPath)
      ? fs.readFileSync(memoryPath, 'utf8').split(/\r?\n/).slice(-20).join('\n')
      : '',
  };
}

function listTradeRecords() {
  const records = [];
  for (const runDate of listRuns()) {
    const run = loadRun(runDate);
    for (const entry of run?.executions ?? []) {
      const data = entry.data ?? {};
      records.push({
        run_date: runDate,
        origin: 'daily',
        decision_id: data.decision_id,
        broker_order_id: data.broker_order_id,
        status: data.status,
        symbol: data.submitted_order?.symbol ?? data.position_delta?.symbol ?? null,
        side: data.submitted_order?.side ?? null,
        quantity: data.submitted_order?.quantity ?? data.position_delta?.quantity_delta ?? null,
        instrument_type: data.submitted_order?.instrument_type ?? null,
        accepted_at: data.accepted_at ?? null,
        filled_price: data.fills?.[0]?.price ?? null,
      });
    }

    for (const entry of run?.emergency ?? []) {
      const payload = entry.data ?? {};
      const execution = payload.execution ?? null;
      const decision = payload.decision ?? null;
      if (!execution || !decision) continue;
      records.push({
        run_date: runDate,
        origin: 'emergency',
        decision_id: decision.decision_id,
        broker_order_id: execution.broker_order_id,
        status: execution.status,
        symbol: decision.symbol,
        side: decision.side,
        quantity: execution.submitted_order?.quantity ?? execution.position_delta?.quantity_delta ?? null,
        instrument_type: execution.submitted_order?.instrument_type ?? decision.instrument_type ?? null,
        accepted_at: execution.accepted_at ?? null,
        filled_price: execution.fills?.[0]?.price ?? null,
      });
    }
  }

  return records.sort((left, right) => String(right.accepted_at ?? '').localeCompare(String(left.accepted_at ?? '')));
}

function buildAgentMap({
  latestRun,
  systemStatus,
  newsMonitor,
  latestDecision,
  latestExecution,
  latestReview,
  latestAnalysis,
  latestNews,
  latestRunSnapshot,
}) {
  const researchAgents = (latestRun?.research ?? []).map(item => {
    const verdict = (latestRun?.fact_checks ?? []).find(verdictItem => verdictItem.data?.artifact_id === item.data?.artifact_id)?.data ?? null;
    return {
      id: `research_${item.data?.topic ?? item.file}`,
      group: '研究代理',
      title: `研究員｜${item.data?.topic ?? item.file}`,
      objective: `針對 ${item.data?.topic ?? '指定主題'} 產出可驗證研究摘要與候選訊號`,
      context: [
        `關注標的：${(item.data?.symbols ?? []).join('、') || '未提供'}`,
        `主張數量：${(item.data?.claims ?? []).length ?? 0}`,
        `來源數量：${(item.data?.sources ?? []).length ?? 0}`,
      ],
      status: verdict?.status === 'fail' ? '需修正' : verdict?.status === 'pass' ? '已驗證' : '進行中',
      output_hint: item.file,
      detail: item.data?.bull_case ?? item.data?.bear_case ?? '',
    };
  });

  const factCheckAgents = (latestRun?.fact_checks ?? []).map(item => ({
    id: `fact_${item.data?.artifact_id ?? item.file}`,
    group: '查核代理',
    title: `事實查核｜${item.data?.artifact_id ?? item.file}`,
    objective: '驗證研究內容的來源、時間戳、關鍵數字與敘述一致性',
    context: [
      `已驗證：${(item.data?.verified_claims ?? []).length}`,
      `爭議：${(item.data?.disputed_claims ?? []).length}`,
      `缺少引用：${(item.data?.missing_citations ?? []).length}`,
    ],
    status: item.data?.status === 'pass' ? '通過' : item.data?.status === 'fail' ? '失敗' : '待補件',
    output_hint: item.file,
    detail: item.data?.stale_claims?.[0] ?? '',
  }));

  const analysisAgents = latestAnalysis.map(item => ({
    id: `analysis_${item.session ?? item.date}`,
    group: '統整代理',
    title: `盤後統整｜${item.session ?? 'analysis'}`,
    objective: '彙總已通過查核的研究輸出，形成下一時段的觀察重點與風險提示',
    context: [
      `觀察清單：${(item.watchlist ?? []).join('、') || '未提供'}`,
      `重點條目：${(item.key_points ?? []).length ?? 0}`,
      `建議動作：${(item.recommended_actions ?? []).length ?? 0}`,
    ],
    status: '已完成',
    output_hint: `${item.session ?? 'analysis'}.json`,
    detail: item.summary ?? '',
  }));

  const emergencyEntry = latestByFile(latestRun?.emergency)?.data ?? null;
  const currentTask = systemStatus?.active_task?.name ?? '待機';

  return [
    {
      id: 'main_account_agent',
      group: '主腦代理',
      title: '主腦｜Main Account Agent',
      objective: '整合研究與查核結果，決定是否形成正式交易提案',
      context: [
        `當前時段：${systemStatus?.current_session ?? '未知'}`,
        `最近決策標的：${latestDecision?.symbol ?? '尚無'}`,
        `最近 thesis：${latestDecision?.thesis ?? '尚無決策'}`,
      ],
      status: currentTask === 'morning_trade' || currentTask === 'emergency' ? '運作中' : latestDecision ? '待命' : '尚未產出',
      output_hint: basenameSafe(systemStatus?.last_task_result?.log_path),
      detail: latestDecision?.risk_verdict ?? '',
    },
    {
      id: 'risk_manager_agent',
      group: '風控代理',
      title: '風控｜Risk Manager Agent',
      objective: '在硬規則內審核部位、訊號新鮮度、流動性與風險預算',
      context: [
        `日內新風險：${systemStatus ? '' : ''}${readJson(path.join(stateDir, 'risk_state.json'))?.new_risk_used_pct ?? 0}`,
        `今日單量：${readJson(path.join(stateDir, 'risk_state.json'))?.order_count_today ?? 0}`,
        `最近 verdict：${latestDecision?.risk_verdict ?? '尚無'}`,
      ],
      status: latestDecision?.risk_verdict?.startsWith('approved') ? '已批准' : latestDecision?.risk_verdict ? '已審核' : '待命',
      output_hint: latestDecision?.decision_id ?? null,
      detail: latestDecision?.invalidation_rule ?? '',
    },
    {
      id: 'execution_planner',
      group: '執行代理',
      title: '執行規劃｜Execution Planner / Broker',
      objective: '將抽象決策轉為 broker 可執行格式，並回寫成交與部位狀態',
      context: [
        `Broker 環境：${readJson(path.join(stateDir, 'broker_env.json'))?.active_env ?? '未知'}`,
        `最近委託：${latestExecution?.broker_order_id ?? '尚無'}`,
        `Run 內現金：${latestRunSnapshot?.account?.cash ?? '尚無'}`,
      ],
      status: systemStatus?.managed_services?.broker?.status === 'running' ? '連線中' : '離線',
      output_hint: latestExecution?.decision_id ?? null,
      detail: latestExecution?.rejection_reason ?? latestExecution?.status ?? '',
    },
    {
      id: 'review_agent',
      group: '復盤代理',
      title: '復盤｜Review Agent',
      objective: '檢查前一日決策品質、規則違反與可萃取教訓',
      context: [
        `最近 review：${latestReview?.decision_id ?? '尚無'}`,
        `品質評等：${latestReview?.decision_quality ?? '尚無'}`,
        `教訓數量：${(latestReview?.lessons ?? []).length ?? 0}`,
      ],
      status: latestReview ? '已完成' : '待命',
      output_hint: latestRun?.review?.[0]?.file ?? null,
      detail: latestReview?.summary ?? '',
    },
    {
      id: 'news_investigator',
      group: '新聞代理',
      title: '新聞調查員｜News Investigator',
      objective: '每小時彙整國際與國內重大新聞，評估是否需要緊急介入交易',
      context: [
        `最近檢查：${newsMonitor?.last_checked_at ?? '尚未檢查'}`,
        `緊急分數：${newsMonitor?.urgency_score ?? 0}`,
        `最新摘要：${(newsMonitor?.summary ?? '').split('\n')[0] ?? '尚無'}`,
      ],
      status: newsMonitor?.urgent ? '觸發緊急監控' : '持續巡檢',
      output_hint: basenameSafe(newsMonitor?.last_snapshot_path),
      detail: emergencyEntry?.decision?.thesis ?? latestNews?.summary ?? '',
    },
    ...researchAgents,
    ...factCheckAgents,
    ...analysisAgents,
  ];
}

function serveStatic(req, res) {
  const requestPath = req.url === '/' ? '/index.html' : req.url;
  const filePath = path.join(publicDir, requestPath.replace(/^\/+/, ''));
  if (!filePath.startsWith(publicDir) || !fs.existsSync(filePath)) {
    sendText(res, 404, 'Not found');
    return true;
  }

  const ext = path.extname(filePath);
  const contentType =
    ext === '.html' ? 'text/html; charset=utf-8' :
    ext === '.css' ? 'text/css; charset=utf-8' :
    ext === '.js' ? 'application/javascript; charset=utf-8' :
    'text/plain; charset=utf-8';

  sendText(res, 200, fs.readFileSync(filePath, 'utf8'), contentType);
  return true;
}

let controlManager = null;
if (process.env.CONTROL_MODE === '1') {
  const module = await import('./control_manager.mjs');
  controlManager = await module.createControlManager({ rootDir });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/api/overview') {
    sendJson(res, 200, loadOverview());
    return;
  }
  if (url.pathname === '/api/system') {
    sendJson(res, 200, controlManager?.getPublicState() ?? {
      system_status: readJson(systemStatusPath),
      news_monitor: readJson(newsMonitorPath),
      system_events: readJsonLines(systemEventsPath).slice(-50),
    });
    return;
  }
  if (url.pathname === '/api/runs') {
    sendJson(res, 200, { runs: listRuns() });
    return;
  }
  if (url.pathname.startsWith('/api/run/')) {
    const runDate = decodeURIComponent(url.pathname.slice('/api/run/'.length));
    const payload = loadRun(runDate);
    if (!payload) {
      sendJson(res, 404, { error: 'run_not_found', run_date: runDate });
      return;
    }
    sendJson(res, 200, payload);
    return;
  }

  serveStatic(req, res);
});

const port = Number(process.env.DASHBOARD_PORT || 8787);
server.listen(port, '127.0.0.1', () => {
  console.log(`Dashboard listening on http://127.0.0.1:${port}`);
  if (process.env.OPEN_BROWSER === '1') {
    spawn('cmd', ['/c', 'start', '', `http://127.0.0.1:${port}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  }
});

async function shutdown() {
  await controlManager?.shutdown();
  server.close();
}

process.on('SIGINT', () => {
  shutdown().finally(() => process.exit(0));
});
process.on('SIGTERM', () => {
  shutdown().finally(() => process.exit(0));
});
