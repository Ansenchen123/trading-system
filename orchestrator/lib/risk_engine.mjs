export function applyHardRiskRules({
  candidate,
  accountSnapshot,
  riskState,
  config,
  factCheckVerdicts,
}) {
  const reasons = [];

  if (riskState.daily_loss_pct >= config.risk.max_daily_loss_pct) {
    reasons.push('daily_loss_limit_reached');
  }
  if (riskState.new_risk_used_pct >= config.risk.max_new_risk_per_day_pct) {
    reasons.push('daily_risk_budget_exhausted');
  }
  if (riskState.order_count_today >= config.risk.max_order_burst) {
    reasons.push('order_burst_limit_reached');
  }
  if ((candidate.position_size_pct ?? 0) > config.risk.max_single_position_pct) {
    reasons.push('single_position_limit_exceeded');
  }
  if ((candidate.signal_age_hours ?? 0) > config.risk.max_signal_age_hours) {
    reasons.push('signal_is_stale');
  }
  if ((candidate.liquidity_score ?? 0) < config.risk.min_liquidity_score) {
    reasons.push('liquidity_too_low');
  }
  if (riskState.blocked_symbols?.includes(candidate.symbol)) {
    reasons.push('symbol_blocked');
  }

  const verdictMap = new Map(factCheckVerdicts.map(verdict => [verdict.artifact_id, verdict]));
  for (const artifactId of candidate.supporting_artifacts ?? []) {
    const verdict = verdictMap.get(artifactId);
    if (!verdict || verdict.status !== 'pass') {
      reasons.push(`fact_check_not_passed:${artifactId}`);
    }
  }

  const approved = reasons.length === 0;
  const riskVerdict = approved ? 'approved' : `rejected:${reasons.join(',')}`;
  const nextRiskUsed = approved
    ? Number(((riskState.new_risk_used_pct ?? 0) + (candidate.position_size_pct ?? 0)).toFixed(4))
    : riskState.new_risk_used_pct ?? 0;

  return {
    approved,
    reasons,
    riskVerdict,
    nextRiskUsed,
    accountSnapshot: {
      equity: accountSnapshot.equity,
      cash: accountSnapshot.cash,
      open_positions: accountSnapshot.positions?.length ?? 0,
    },
  };
}
