const STATUS_VALUES = new Set(['pass', 'fail', 'needs_revision']);
const ENV_VALUES = new Set(['paper', 'test', 'live']);
const INSTRUMENT_VALUES = new Set(['regular_lot', 'odd_lot']);
const SIDE_VALUES = new Set(['buy', 'sell']);
const INTENT_VALUES = new Set(['open', 'add', 'reduce', 'close']);
const ORDER_STYLE_VALUES = new Set(['market', 'limit']);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function assertArray(value, message) {
  assert(Array.isArray(value), message);
}

function assertString(value, message) {
  assert(typeof value === 'string' && value.trim().length > 0, message);
}

function assertNumber(value, message) {
  assert(typeof value === 'number' && Number.isFinite(value), message);
}

export function validateResearchArtifact(artifact) {
  assert(artifact && typeof artifact === 'object', 'artifact must be an object');
  for (const key of ['artifact_id', 'date', 'topic', 'bull_case', 'bear_case']) {
    assertString(artifact[key], `artifact.${key} must be a non-empty string`);
  }
  for (const key of ['symbols', 'claims', 'evidence', 'sources', 'unknowns']) {
    assertArray(artifact[key], `artifact.${key} must be an array`);
  }
  assertNumber(artifact.confidence, 'artifact.confidence must be a number');
  return artifact;
}

export function validateFactCheckVerdict(verdict) {
  assert(verdict && typeof verdict === 'object', 'verdict must be an object');
  assertString(verdict.artifact_id, 'verdict.artifact_id must be a non-empty string');
  assert(STATUS_VALUES.has(verdict.status), 'verdict.status is invalid');
  for (const key of ['verified_claims', 'disputed_claims', 'stale_claims', 'missing_citations']) {
    assertArray(verdict[key], `verdict.${key} must be an array`);
  }
  assertNumber(verdict.confidence, 'verdict.confidence must be a number');
  return verdict;
}

export function validateTradeDecision(decision) {
  assert(decision && typeof decision === 'object', 'decision must be an object');
  for (const key of [
    'decision_id',
    'market',
    'symbol',
    'thesis',
    'price_rule',
    'quantity_rule',
    'invalidation_rule',
    'stop_rule',
    'take_profit_rule',
    'risk_budget_tag',
    'risk_verdict',
    'approved_at',
  ]) {
    assertString(decision[key], `decision.${key} must be a non-empty string`);
  }
  assert(ENV_VALUES.has(decision.env), 'decision.env is invalid');
  assert(INSTRUMENT_VALUES.has(decision.instrument_type), 'decision.instrument_type is invalid');
  assert(SIDE_VALUES.has(decision.side), 'decision.side is invalid');
  assert(INTENT_VALUES.has(decision.intent), 'decision.intent is invalid');
  assert(ORDER_STYLE_VALUES.has(decision.order_style), 'decision.order_style is invalid');
  assertArray(decision.supporting_artifacts, 'decision.supporting_artifacts must be an array');
  assertNumber(decision.expected_holding_days, 'decision.expected_holding_days must be a number');
  return decision;
}

export function validateExecutionResult(result) {
  assert(result && typeof result === 'object', 'execution result must be an object');
  for (const key of [
    'decision_id',
    'broker_env',
    'broker_order_id',
    'status',
    'accepted_at',
    'account_snapshot_ref',
  ]) {
    assertString(result[key], `execution.${key} must be a non-empty string`);
  }
  assert(result.submitted_order && typeof result.submitted_order === 'object', 'execution.submitted_order must be an object');
  assertArray(result.fills, 'execution.fills must be an array');
  assert(typeof result.position_delta === 'object', 'execution.position_delta must be an object');
  return result;
}
