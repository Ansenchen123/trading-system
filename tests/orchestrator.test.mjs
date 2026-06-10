import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import config from '../config/defaults.json' with { type: 'json' };
import { applyHardRiskRules } from '../orchestrator/lib/risk_engine.mjs';
import {
  validateExecutionResult,
  validateFactCheckVerdict,
  validateResearchArtifact,
  validateTradeDecision,
} from '../orchestrator/lib/contracts.mjs';
import { getSessionName } from '../orchestrator/lib/session_utils.mjs';
import { acquireSingleInstanceLock, releaseSingleInstanceLock } from '../dashboard/control_manager.mjs';

test('contracts validate well-formed payloads', () => {
  const artifact = validateResearchArtifact({
    artifact_id: 'artifact_1',
    date: '2026-04-16',
    topic: 'macro_policy',
    symbols: ['2330'],
    claims: ['claim'],
    evidence: ['evidence'],
    sources: ['source'],
    bull_case: 'bull',
    bear_case: 'bear',
    unknowns: ['unknown'],
    confidence: 0.8,
  });
  const verdict = validateFactCheckVerdict({
    artifact_id: artifact.artifact_id,
    status: 'pass',
    verified_claims: artifact.claims,
    disputed_claims: [],
    stale_claims: [],
    missing_citations: [],
    confidence: 0.7,
  });
  const decision = validateTradeDecision({
    decision_id: 'decision_1',
    env: 'test',
    market: 'tw_stock',
    instrument_type: 'regular_lot',
    symbol: '2330',
    side: 'buy',
    intent: 'open',
    order_style: 'limit',
    price_rule: 'limit rule',
    quantity_rule: 'quantity rule',
    thesis: 'thesis',
    expected_holding_days: 5,
    invalidation_rule: 'invalid',
    stop_rule: 'stop',
    take_profit_rule: 'take profit',
    risk_budget_tag: 'starter',
    supporting_artifacts: [artifact.artifact_id],
    risk_verdict: 'approved',
    approved_at: '2026-04-16T00:00:00Z',
  });
  const execution = validateExecutionResult({
    decision_id: decision.decision_id,
    broker_env: 'test',
    broker_order_id: 'order_1',
    status: 'filled',
    submitted_order: { symbol: '2330' },
    accepted_at: '2026-04-16T00:00:00Z',
    fills: [],
    rejection_reason: null,
    position_delta: { quantity_delta: 1000 },
    account_snapshot_ref: 'account.json',
  });

  assert.equal(verdict.status, 'pass');
  assert.equal(execution.status, 'filled');
});

test('risk engine rejects stale or unchecked trades', () => {
  const result = applyHardRiskRules({
    candidate: {
      symbol: '2330',
      position_size_pct: 0.25,
      signal_age_hours: 20,
      liquidity_score: 0.2,
      supporting_artifacts: ['artifact_1'],
    },
    accountSnapshot: {
      equity: 1000000,
      cash: 1000000,
      positions: [],
    },
    riskState: {
      daily_loss_pct: 0.0,
      new_risk_used_pct: 0.0,
      order_count_today: 0,
      blocked_symbols: [],
    },
    config,
    factCheckVerdicts: [],
  });

  assert.equal(result.approved, false);
  assert.ok(result.reasons.includes('single_position_limit_exceeded'));
  assert.ok(result.reasons.includes('signal_is_stale'));
  assert.ok(result.reasons.some(reason => reason.startsWith('fact_check_not_passed')));
});

test('session clock resolves morning afternoon and night windows', () => {
  assert.equal(getSessionName(new Date('2026-04-16T01:00:00+08:00'), config.system.sessions), 'night');
  assert.equal(getSessionName(new Date('2026-04-16T09:30:00+08:00'), config.system.sessions), 'morning');
  assert.equal(getSessionName(new Date('2026-04-16T15:00:00+08:00'), config.system.sessions), 'afternoon');
});

test('risk engine accepts emergency supporting artifacts when verdict ids match', () => {
  const result = applyHardRiskRules({
    candidate: {
      symbol: '2330',
      position_size_pct: 0.05,
      signal_age_hours: 1,
      liquidity_score: 0.8,
      supporting_artifacts: ['Taiwan semiconductor tariff shock'],
    },
    accountSnapshot: {
      equity: 1000000,
      cash: 1000000,
      positions: [],
    },
    riskState: {
      daily_loss_pct: 0,
      new_risk_used_pct: 0,
      order_count_today: 0,
      blocked_symbols: [],
    },
    config,
    factCheckVerdicts: [{
      artifact_id: 'Taiwan semiconductor tariff shock',
      status: 'pass',
      verified_claims: ['Taiwan semiconductor tariff shock'],
      disputed_claims: [],
      stale_claims: [],
      missing_citations: [],
      confidence: 0.7,
    }],
  });

  assert.equal(result.approved, true);
  assert.deepEqual(result.reasons, []);
});

test('control manager enforces a single running instance', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trading-system-lock-'));
  const lockPath = path.join(tempRoot, 'state', 'control_manager.lock');

  const first = acquireSingleInstanceLock(lockPath);
  const originalKill = process.kill;
  try {
    const foreignPid = process.pid + 100000;
    process.kill = ((pid, signal) => {
      if (pid === foreignPid && signal === 0) return true;
      return originalKill(pid, signal);
    });
    fs.writeFileSync(lockPath, JSON.stringify({
      pid: foreignPid,
      acquired_at: new Date().toISOString(),
    }, null, 2));
    await assert.rejects(
      async () => {
        acquireSingleInstanceLock(lockPath);
      },
      error => error?.code === 'CONTROL_MANAGER_ALREADY_RUNNING',
    );
  } finally {
    process.kill = originalKill;
  }

  releaseSingleInstanceLock(lockPath, first);
  const second = acquireSingleInstanceLock(lockPath);
  assert.equal(second.pid, process.pid);
  releaseSingleInstanceLock(lockPath, second);
});
