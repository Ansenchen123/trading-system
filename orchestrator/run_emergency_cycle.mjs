import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { executeDecision, getAccountState, getPositions } from './lib/broker_client.mjs';
import { runEmergencyDecisionAgent } from './lib/agent_runner.mjs';
import { validateExecutionResult, validateTradeDecision } from './lib/contracts.mjs';
import { appendJsonLine, ensureDir, isoDate, readJson, writeJson } from './lib/fs_utils.mjs';
import { applyHardRiskRules } from './lib/risk_engine.mjs';

function parseArgs(argv) {
  const options = {
    date: isoDate(),
    agentMode: null,
    brokerUrl: 'http://127.0.0.1:8765',
    env: null,
    newsFile: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--date') options.date = argv[++index];
    else if (value === '--agent-mode') options.agentMode = argv[++index];
    else if (value === '--broker-url') options.brokerUrl = argv[++index];
    else if (value === '--env') options.env = argv[++index];
    else if (value === '--news-file') options.newsFile = argv[++index];
  }
  return options;
}

function buildTradeDecision({ candidate, riskResult, env, runDate }) {
  return {
    decision_id: `emergency_${runDate}_${randomUUID()}`,
    env,
    market: 'tw_stock',
    instrument_type: 'regular_lot',
    symbol: candidate.symbol,
    side: candidate.side,
    intent: candidate.intent,
    order_style: 'limit',
    price_rule: candidate.price_rule,
    quantity_rule: candidate.quantity_rule,
    thesis: candidate.thesis,
    expected_holding_days: candidate.expected_holding_days,
    invalidation_rule: candidate.invalidation_rule,
    stop_rule: candidate.stop_rule,
    take_profit_rule: candidate.take_profit_rule,
    risk_budget_tag: candidate.risk_budget_tag,
    supporting_artifacts: candidate.supporting_artifacts,
    risk_verdict: riskResult.riskVerdict,
    approved_at: new Date().toISOString(),
  };
}

function buildEmergencyFactCheckVerdicts(candidate) {
  const artifactIds = Array.isArray(candidate.supporting_artifacts) && candidate.supporting_artifacts.length > 0
    ? candidate.supporting_artifacts
    : ['emergency_news_monitor'];

  return artifactIds.map(artifactId => ({
    artifact_id: artifactId,
    status: 'pass',
    verified_claims: candidate.supporting_artifacts ?? [],
    disputed_claims: [],
    stale_claims: [],
    missing_citations: [],
    confidence: 0.65,
  }));
}

async function main() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const repoRoot = path.resolve(rootDir, '..');
  const options = parseArgs(process.argv.slice(2));
  const config = readJson(path.join(rootDir, 'config', 'defaults.json'));
  const agentMode = options.agentMode ?? config.system.managedAgentMode ?? config.defaultAgentMode;
  const env = options.env ?? readJson(path.join(rootDir, 'state', 'broker_env.json')).active_env;
  const agentRuntimeRoot = path.resolve(repoRoot, 'agent_runtime');
  const newsSnapshot = readJson(options.newsFile ?? path.join(rootDir, 'state', 'news_monitor.json'));
  if (!newsSnapshot?.urgent) {
    console.log(JSON.stringify({
      run_date: options.date,
      status: 'skipped',
      reason: 'latest_news_snapshot_not_urgent',
    }, null, 2));
    return;
  }

  const runRoot = path.join(rootDir, 'runs', options.date);
  const emergencyDir = path.join(runRoot, 'emergency');
  const snapshotsDir = path.join(runRoot, 'snapshots');
  ensureDir(emergencyDir);
  ensureDir(snapshotsDir);
  const eventLogPath = path.join(runRoot, 'events.jsonl');

  const accountSnapshotPath = path.join(rootDir, 'state', 'account_state.json');
  const riskStatePath = path.join(rootDir, 'state', 'risk_state.json');
  const accountSnapshot = readJson(accountSnapshotPath);
  const riskState = readJson(riskStatePath);
  const accountState = await getAccountState(options.brokerUrl);
  const positions = await getPositions(options.brokerUrl);
  accountSnapshot.as_of = accountState.as_of;
  accountSnapshot.cash = accountState.cash;
  accountSnapshot.equity = accountState.equity;
  accountSnapshot.positions = positions.positions;
  writeJson(accountSnapshotPath, accountSnapshot);
  writeJson(path.join(snapshotsDir, 'account_before_emergency.json'), {
    captured_at: new Date().toISOString(),
    account: accountState,
    positions: positions.positions,
    account_state: accountSnapshot,
  });

  appendJsonLine(eventLogPath, {
    timestamp: new Date().toISOString(),
    run_date: options.date,
    stage: 'emergency_cycle_started',
    urgency_score: newsSnapshot.urgency_score,
    news_snapshot_path: options.newsFile ?? null,
  });

  const candidate = await runEmergencyDecisionAgent({
    newsSnapshot,
    accountSnapshot,
    config,
    agentMode,
    agentRuntimeRoot,
  });
  const factCheckVerdicts = buildEmergencyFactCheckVerdicts(candidate);
  const riskResult = applyHardRiskRules({
    candidate,
    accountSnapshot,
    riskState,
    config,
    factCheckVerdicts,
  });

  const candidatePath = path.join(emergencyDir, `candidate_${Date.now()}.json`);
  writeJson(candidatePath, {
    candidate,
    fact_check_verdicts: factCheckVerdicts,
    risk: riskResult,
    news_snapshot: newsSnapshot,
  });

  if (!riskResult.approved) {
    appendJsonLine(eventLogPath, {
      timestamp: new Date().toISOString(),
      run_date: options.date,
      stage: 'emergency_rejected',
      reasons: riskResult.reasons,
      output_path: candidatePath,
    });
    console.log(JSON.stringify({
      run_date: options.date,
      status: 'rejected',
      reasons: riskResult.reasons,
      output_path: candidatePath,
    }, null, 2));
    return;
  }

  const decision = validateTradeDecision(buildTradeDecision({ candidate, riskResult, env, runDate: options.date }));
  const executionResult = validateExecutionResult(await executeDecision(options.brokerUrl, decision));
  const executionPath = path.join(emergencyDir, `${decision.decision_id}.json`);
  const accountAfter = await getAccountState(options.brokerUrl);
  const positionsAfter = await getPositions(options.brokerUrl);
  accountSnapshot.as_of = accountAfter.as_of;
  accountSnapshot.cash = accountAfter.cash;
  accountSnapshot.equity = accountAfter.equity;
  accountSnapshot.positions = positionsAfter.positions;
  writeJson(accountSnapshotPath, accountSnapshot);
  writeJson(path.join(snapshotsDir, `account_after_${decision.decision_id}.json`), {
    captured_at: new Date().toISOString(),
    decision_id: decision.decision_id,
    account: accountAfter,
    positions: positionsAfter.positions,
    account_state: accountSnapshot,
  });
  writeJson(executionPath, {
    decision,
    execution: executionResult,
    news_snapshot: newsSnapshot,
  });

  riskState.as_of = new Date().toISOString();
  riskState.new_risk_used_pct = riskResult.nextRiskUsed;
  riskState.order_count_today = (riskState.order_count_today ?? 0) + 1;
  writeJson(riskStatePath, riskState);

  appendJsonLine(eventLogPath, {
    timestamp: new Date().toISOString(),
    run_date: options.date,
    stage: 'emergency_cycle_completed',
    decision_id: decision.decision_id,
    execution_status: executionResult.status,
    output_path: executionPath,
  });

  console.log(JSON.stringify({
    run_date: options.date,
    decision_id: decision.decision_id,
    execution_status: executionResult.status,
    output_path: executionPath,
  }, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
