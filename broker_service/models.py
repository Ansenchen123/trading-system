from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any


def utc_now_iso() -> str:
    return datetime.now(UTC).isoformat()


@dataclass
class Decision:
    decision_id: str
    env: str
    market: str
    instrument_type: str
    symbol: str
    side: str
    intent: str
    order_style: str
    price_rule: str
    quantity_rule: str
    thesis: str
    expected_holding_days: int
    invalidation_rule: str
    stop_rule: str
    take_profit_rule: str
    risk_budget_tag: str
    supporting_artifacts: list[str]
    risk_verdict: str
    approved_at: str

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> "Decision":
        return cls(**payload)


@dataclass
class ExecutionResult:
    decision_id: str
    broker_env: str
    broker_order_id: str
    status: str
    submitted_order: dict[str, Any]
    accepted_at: str
    fills: list[dict[str, Any]] = field(default_factory=list)
    rejection_reason: str | None = None
    position_delta: dict[str, Any] = field(default_factory=dict)
    account_snapshot_ref: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "decision_id": self.decision_id,
            "broker_env": self.broker_env,
            "broker_order_id": self.broker_order_id,
            "status": self.status,
            "submitted_order": self.submitted_order,
            "accepted_at": self.accepted_at,
            "fills": self.fills,
            "rejection_reason": self.rejection_reason,
            "position_delta": self.position_delta,
            "account_snapshot_ref": self.account_snapshot_ref,
        }
