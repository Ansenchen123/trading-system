from __future__ import annotations

import hashlib
import os
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Any

from .models import Decision, ExecutionResult, utc_now_iso
from .store import FileStore


class BrokerError(Exception):
    pass


class AbstractBrokerAdapter(ABC):
    def __init__(self, state_dir: Path, env_name: str) -> None:
        self.env_name = env_name
        self.store = FileStore(state_dir / env_name)

    def get_account_state(self) -> dict[str, Any]:
        account = self.store.read_json(
            "account.json",
            {
                "as_of": utc_now_iso(),
                "cash": 1000000,
                "equity": 1000000,
                "realized_pnl": 0,
                "unrealized_pnl": 0,
                "open_orders": [],
            },
        )
        account["as_of"] = utc_now_iso()
        self.store.write_json("account.json", account)
        return account

    def get_positions(self) -> dict[str, Any]:
        return {"positions": self.store.read_json("positions.json", [])}

    @abstractmethod
    def execute_decision(self, decision: Decision) -> ExecutionResult:
        raise NotImplementedError


class FileBackedAdapter(AbstractBrokerAdapter):
    def _decision_signature(self, decision: Decision) -> str:
        return hashlib.sha256(decision.decision_id.encode("utf-8")).hexdigest()

    def execute_decision(self, decision: Decision) -> ExecutionResult:
        dedupe_map = self.store.read_json("decision_map.json", {})
        if decision.decision_id in dedupe_map:
            return ExecutionResult(
                decision_id=decision.decision_id,
                broker_env=self.env_name,
                broker_order_id=dedupe_map[decision.decision_id],
                status="duplicate_rejected",
                submitted_order={"symbol": decision.symbol, "side": decision.side},
                accepted_at=utc_now_iso(),
                fills=[],
                rejection_reason="duplicate_decision_guard",
                position_delta={},
                account_snapshot_ref="account.json",
            )

        order_id = f"{self.env_name}_{self._decision_signature(decision)[:12]}"
        dedupe_map[decision.decision_id] = order_id
        self.store.write_json("decision_map.json", dedupe_map)

        positions = self.store.read_json("positions.json", [])
        quantity = 1000 if decision.instrument_type == "regular_lot" else 100
        delta = quantity if decision.side == "buy" else -quantity

        existing = next((item for item in positions if item["symbol"] == decision.symbol), None)
        if existing:
            existing["quantity"] += delta
        else:
            positions.append(
                {
                    "symbol": decision.symbol,
                    "quantity": delta,
                    "instrument_type": decision.instrument_type,
                }
            )
        positions = [item for item in positions if item["quantity"] != 0]
        self.store.write_json("positions.json", positions)

        account = self.get_account_state()
        price = 100.0
        cash_delta = quantity * price
        if decision.side == "buy":
            account["cash"] -= cash_delta
        else:
            account["cash"] += cash_delta
        account["equity"] = account["cash"]
        orders = account.get("open_orders", [])
        orders.append(
            {
                "order_id": order_id,
                "symbol": decision.symbol,
                "side": decision.side,
                "quantity": quantity,
                "status": "filled",
                "filled_at": utc_now_iso(),
            }
        )
        account["open_orders"] = orders
        self.store.write_json("account.json", account)

        return ExecutionResult(
            decision_id=decision.decision_id,
            broker_env=self.env_name,
            broker_order_id=order_id,
            status="filled",
            submitted_order={
                "symbol": decision.symbol,
                "side": decision.side,
                "instrument_type": decision.instrument_type,
                "quantity": quantity,
                "order_style": decision.order_style,
                "price_rule": decision.price_rule,
            },
            accepted_at=utc_now_iso(),
            fills=[
                {
                    "quantity": quantity,
                    "price": price,
                    "filled_at": utc_now_iso(),
                }
            ],
            rejection_reason=None,
            position_delta={"symbol": decision.symbol, "quantity_delta": delta},
            account_snapshot_ref="account.json",
        )


class PaperBrokerAdapter(FileBackedAdapter):
    pass


class TestBrokerAdapter(FileBackedAdapter):
    pass


class SinopacBrokerAdapter(AbstractBrokerAdapter):
    def __init__(self, state_dir: Path, env_name: str) -> None:
        super().__init__(state_dir, env_name)
        self.api_key = os.getenv("SINOPAC_API_KEY")
        self.secret_key = os.getenv("SINOPAC_SECRET_KEY")
        self.ca_path = os.getenv("SINOPAC_CA_PATH")
        self.ca_password = os.getenv("SINOPAC_CA_PASSWORD")

    def execute_decision(self, decision: Decision) -> ExecutionResult:
        if os.getenv("SINOPAC_ENABLE_LIVE") != "1":
            raise BrokerError("live_trading_disabled")
        if not all([self.api_key, self.secret_key]):
            raise BrokerError("missing_sinopac_credentials")

        try:
            import shioaji  # type: ignore  # noqa: F401
        except ImportError as exc:
            raise BrokerError("shioaji_not_installed") from exc

        raise BrokerError(
            "Sinopac live adapter boundary is implemented but order mapping must be completed with your live account details."
        )


class LiveBrokerAdapter(AbstractBrokerAdapter):
    def __init__(self, state_dir: Path, env_name: str) -> None:
        super().__init__(state_dir, env_name)
        self.delegate = SinopacBrokerAdapter(state_dir, env_name)

    def get_account_state(self) -> dict[str, Any]:
        return self.delegate.get_account_state()

    def get_positions(self) -> dict[str, Any]:
        return self.delegate.get_positions()

    def execute_decision(self, decision: Decision) -> ExecutionResult:
        return self.delegate.execute_decision(decision)
