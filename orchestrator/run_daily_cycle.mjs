import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getAccountState, getPositions, executeDecision } from './lib/broker_client.mjs';
import { ensureDir, readJson, writeJson, writeText, appendText, appendJsonLine, isoDate } from './lib/fs_utils.mjs';
import { validateResearchArtifact, validateFactCheckVerdict, validateTradeDecision, validateExecutionResult } from './lib/contracts.mjs';
import { runResearchSubagent, runFactCheckAgent, runMainAgent, runReviewAgent } from './lib/agent_runner.mjs';
import { applyHardRiskRules } from './lib/risk_engine.mjs';

function parseArgs(argv) {
  const options = {
    date: isoDate(),
    agentMode: null,
    brokerUrl: 'http://127.0.0.1:8765',
    env: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--date') options.date = argv[++index];
    else if (value === '--agent-mode') options.agentMode = argv[++index];
    else if (value === '--broker-url') options.brokerUrl = argv[++index];
    else if (value === '--env') options.env = argv[++index];
  }
  return options;
}

function buildTradeDecision({ candidate, riskResult, env, runDate }) {
  return {
    decision_id: `decision_${runDate}_${randomUUID()}`,
    env,
    market: 'tw_stock',
    instrument_type: candidate.instrument_type ?? 'regular_lot',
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

function buildRunPaths(rootDir, runDate) {
  const runRoot = path.join(rootDir, 'runs', runDate);
  return {
    runRoot,
    researchDir: path.join(runRoot, 'research'),
    factChecksDir: path.join(runRoot, 'fact_checks'),
    decisionsDir: path.join(runRoot, 'decisions'),
    executionsDir: path.join(runRoot, 'executions'),
    reviewDir: path.join(runRoot, 'review'),
    snapshotsDir: path.join(runRoot, 'snapshots'),
    eventLogPath: path.join(runRoot, 'events.jsonl'),
  };
}

function createEventLogger(runPaths, runDate, agentMode, env) {
  return function logEvent(stage, payload = {}) {
    appendJsonLine(runPaths.eventLogPath, {
      timestamp: new Date().toISOString(),
      run_date: runDate,
      agent_mode: agentMode,
      broker_env: env,
      stage,
      ...payload,
    });
  };
}

async function main() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const repoRoot = path.resolve(rootDir, '..');
  const options = parseArgs(process.argv.slice(2));
  const config = readJson(path.join(rootDir, 'config', 'defaults.json'));
  const agentMode = options.agentMode ?? config.defaultAgentMode;
  const env = options.env ?? readJson(path.join(rootDir, 'state', 'broker_env.json')).active_env;
  const agentRuntimeRoot = path.resolve(repoRoot, 'agent_runtime');
  const runPaths = buildRunPaths(rootDir, options.date);
  const logEvent = createEventLogger(runPaths, options.date, agentMode, env);

  for (const dir of Object.values(runPaths)) {
    if (typeof dir === 'string' && !dir.endsWith('.jsonl')) {
      ensureDir(dir);
    }
  }
  logEvent('run_started', { run_root: runPaths.runRoot });

  const accountSnapshotPath = path.join(rootDir, 'state', 'account_state.json');
  const riskStatePath = path.join(rootDir, 'state', 'risk_state.json');
  const killSwitch = readJson(path.join(rootDir, 'state', 'kill_switch.json'));
  if (killSwitch.enabled) {
    throw new Error(`Kill switch is enabled: ${killSwitch.reason || 'no reason supplied'}`);
  }

  const accountSnapshot = readJson(accountSnapshotPath);
  const riskState = readJson(riskStatePath);
  const accountState = await getAccountState(options.brokerUrl);
  const positions = await getPositions(options.brokerUrl);
  accountSnapshot.as_of = accountState.as_of;
  accountSnapshot.cash = accountState.cash;
  accountSnapshot.equity = accountState.equity;
  accountSnapshot.positions = positions.positions;
  accountSnapshot.open_orders = accountState.open_orders ?? [];
  accountSnapshot.realized_pnl = accountState.realized_pnl ?? accountSnapshot.realized_pnl;
  accountSnapshot.unrealized_pnl = accountState.unrealized_pnl ?? accountSnapshot.unrealized_pnl;
  writeJson(accountSnapshotPath, accountSnapshot);
  writeJson(path.join(runPaths.snapshotsDir, 'account_before.json'), {
    captured_at: new Date().toISOString(),
    account: accountState,
    positions: positions.positions,
    account_state: accountSnapshot,
  });
  logEvent('account_synced', {
    cash: accountSnapshot.cash,
    equity: accountSnapshot.equity,
    position_count: accountSnapshot.positions.length,
  });

  const researchArtifacts = [];
  for (const topic of config.researchTopics) {
    logEvent('research_started', { agent: 'research_subagent', topic });
    const artifact = validateResearchArtifact(await runResearchSubagent({
      topic,
      runDate: options.date,
      config,
      agentMode,
      agentRuntimeRoot,
    }));
    researchArtifacts.push(artifact);
    const artifactPath = path.join(runPaths.researchDir, `${artifact.artifact_id}.json`);
    writeJson(artifactPath, artifact);
    logEvent('research_completed', {
      agent: 'research_subagent',
      topic,
      artifact_id: artifact.artifact_id,
      output_path: artifactPath,
      symbols: artifact.symbols,
      confidence: artifact.confidence,
    });
  }

  const factCheckVerdicts = [];
  for (const artifact of researchArtifacts) {
    logEvent('fact_check_started', {
      agent: 'fact_check_agent',
      artifact_id: artifact.artifact_id,
    });
    const verdict = validateFactCheckVerdict(await runFactCheckAgent({
      artifact,
      agentMode,
      agentRuntimeRoot,
    }));
    factCheckVerdicts.push(verdict);
    const verdictPath = path.join(runPaths.factChecksDir, `${verdict.artifact_id}.json`);
    writeJson(verdictPath, verdict);
    logEvent('fact_check_completed', {
      agent: 'fact_check_agent',
      artifact_id: verdict.artifact_id,
      status: verdict.status,
      output_path: verdictPath,
      confidence: verdict.confidence,
    });
  }

  logEvent('main_agent_started', { agent: 'main_account_agent' });
  const candidate = await runMainAgent({
    researchArtifacts,
    factCheckVerdicts,
    runDate: options.date,
    config,
    agentMode,
    agentRuntimeRoot,
  });
  const candidatePath = path.join(runPaths.decisionsDir, 'candidate.json');
  writeJson(candidatePath, candidate);
  logEvent('main_agent_completed', {
    agent: 'main_account_agent',
    output_path: candidatePath,
    symbol: candidate.symbol,
    side: candidate.side,
    intent: candidate.intent,
  });

  logEvent('risk_evaluation_started', { agent: 'risk_manager_agent', symbol: candidate.symbol });
  const riskResult = applyHardRiskRules({
    candidate,
    accountSnapshot,
    riskState,
    config,
    factCheckVerdicts,
  });
  logEvent('risk_evaluation_completed', {
    agent: 'risk_manager_agent',
    approved: riskResult.approved,
    reasons: riskResult.reasons,
    risk_verdict: riskResult.riskVerdict,
  });

  if (!riskResult.approved) {
    const rejectedDecision = {
      date: options.date,
      candidate,
      risk: riskResult,
      env,
      status: 'rejected_before_execution',
    };
    writeJson(path.join(runPaths.decisionsDir, 'rejected_candidate.json'), rejectedDecision);
    logEvent('run_rejected_before_execution', {
      output_path: path.join(runPaths.decisionsDir, 'rejected_candidate.json'),
      reasons: riskResult.reasons,
    });
    console.log(JSON.stringify(rejectedDecision, null, 2));
    return;
  }

  logEvent('execution_planner_started', { agent: 'execution_planner', symbol: candidate.symbol });
  const decision = validateTradeDecision(buildTradeDecision({ candidate, riskResult, env, runDate: options.date }));
  const decisionPath = path.join(runPaths.decisionsDir, `${decision.decision_id}.json`);
  writeJson(decisionPath, decision);
  logEvent('execution_planner_completed', {
    agent: 'execution_planner',
    decision_id: decision.decision_id,
    output_path: decisionPath,
  });

  logEvent('broker_execution_started', {
    agent: 'broker_service',
    decision_id: decision.decision_id,
  });
  const executionResult = validateExecutionResult(await executeDecision(options.brokerUrl, decision));
  const executionPath = path.join(runPaths.executionsDir, `${decision.decision_id}.json`);
  writeJson(executionPath, executionResult);
  const accountAfter = await getAccountState(options.brokerUrl);
  const positionsAfter = await getPositions(options.brokerUrl);
  accountSnapshot.as_of = accountAfter.as_of;
  accountSnapshot.cash = accountAfter.cash;
  accountSnapshot.equity = accountAfter.equity;
  accountSnapshot.positions = positionsAfter.positions;
  accountSnapshot.open_orders = accountAfter.open_orders ?? [];
  accountSnapshot.realized_pnl = accountAfter.realized_pnl ?? accountSnapshot.realized_pnl;
  accountSnapshot.unrealized_pnl = accountAfter.unrealized_pnl ?? accountSnapshot.unrealized_pnl;
  writeJson(accountSnapshotPath, accountSnapshot);
  writeJson(path.join(runPaths.snapshotsDir, `account_after_${decision.decision_id}.json`), {
    captured_at: new Date().toISOString(),
    decision_id: decision.decision_id,
    account: accountAfter,
    positions: positionsAfter.positions,
    account_state: accountSnapshot,
  });
  logEvent('broker_execution_completed', {
    agent: 'broker_service',
    decision_id: decision.decision_id,
    status: executionResult.status,
    output_path: executionPath,
  });

  riskState.as_of = new Date().toISOString();
  riskState.new_risk_used_pct = riskResult.nextRiskUsed;
  riskState.order_count_today = (riskState.order_count_today ?? 0) + 1;
  writeJson(riskStatePath, riskState);

  const previousDay = new Date(`${options.date}T00:00:00`);
  previousDay.setDate(previousDay.getDate() - 1);
  const previousDate = isoDate(previousDay);
  const previousRunRoot = path.join(rootDir, 'runs', previousDate);
  let previousDecision = null;
  if (fs.existsSync(path.join(previousRunRoot, 'decisions'))) {
    const files = fs.readdirSync(path.join(previousRunRoot, 'decisions')).filter(file => file.endsWith('.json'));
    if (files.length > 0) {
      previousDecision = readJson(path.join(previousRunRoot, 'decisions', files[0]));
    }
  }

  const review = await runReviewAgent({
    previousDecision,
    runDate: options.date,
    agentMode,
  });
  const reviewPath = path.join(runPaths.reviewDir, `review_${options.date}.json`);
  writeJson(reviewPath, review);
  logEvent('review_completed', {
    agent: 'review_agent',
    output_path: reviewPath,
    decision_quality: review.decision_quality,
  });

  const memoryPath = path.join(rootDir, 'memory', 'strategy_memory.md');
  appendText(memoryPath, [
    '',
    `## ${options.date}`,
    `- Decision: ${decision.decision_id} on ${decision.symbol} (${decision.side}/${decision.intent})`,
    `- Risk verdict: ${decision.risk_verdict}`,
    `- Lesson: ${(review.lessons ?? ['No lessons produced'])[0]}`,
    ''
  ].join('\n'));
  logEvent('memory_updated', {
    agent: 'memory_curator_agent',
    output_path: memoryPath,
  });

  const summaryPath = path.join(runPaths.runRoot, 'summary.md');
  writeText(summaryPath, [
    `# Daily Summary - ${options.date}`,
    '',
    `- Agent mode: ${agentMode}`,
    `- Broker env: ${env}`,
    `- Decision: ${decision.decision_id}`,
    `- Symbol: ${decision.symbol}`,
    `- Execution status: ${executionResult.status}`,
    `- Risk verdict: ${decision.risk_verdict}`,
  ].join('\n'));
  logEvent('run_completed', {
    decision_id: decision.decision_id,
    summary_path: summaryPath,
  });

  console.log(JSON.stringify({
    run_date: options.date,
    agent_mode: agentMode,
    broker_env: env,
    decision_id: decision.decision_id,
    execution_status: executionResult.status,
    run_root: runPaths.runRoot,
  }, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
