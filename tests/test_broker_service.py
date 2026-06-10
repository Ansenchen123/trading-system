from __future__ import annotations

import json
import shutil
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from broker_service.app import BrokerServiceHandler, ROOT


def http_json(method: str, url: str, payload=None):
    data = None
    headers = {"Content-Type": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read().decode("utf-8"))


class BrokerServiceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), BrokerServiceHandler)
        cls.port = cls.server.server_port
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        time.sleep(0.1)

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def setUp(self):
        runtime_dir = ROOT / "state" / "broker_runtime" / "test"
        if runtime_dir.exists():
            shutil.rmtree(runtime_dir)
        broker_env = ROOT / "state" / "broker_env.json"
        broker_env.write_text(
            json.dumps({"active_env": "test", "allowed_envs": ["paper", "test", "live"]}, indent=2),
            encoding="utf-8",
        )
        kill_switch = ROOT / "state" / "kill_switch.json"
        kill_switch.write_text(
            json.dumps({"enabled": False, "reason": "", "updated_at": None}, indent=2),
            encoding="utf-8",
        )

    def test_health_and_account(self):
        health = http_json("GET", f"http://127.0.0.1:{self.port}/health")
        self.assertTrue(health["ok"])
        account = http_json("GET", f"http://127.0.0.1:{self.port}/v1/account")
        self.assertIn("cash", account)

    def test_decision_execution_and_deduplication(self):
        http_json("POST", f"http://127.0.0.1:{self.port}/v1/admin/env", {"active_env": "test"})
        decision = {
            "decision_id": "unit_test_decision",
            "env": "test",
            "market": "tw_stock",
            "instrument_type": "regular_lot",
            "symbol": "2330",
            "side": "buy",
            "intent": "open",
            "order_style": "limit",
            "price_rule": "limit near last price",
            "quantity_rule": "starter position",
            "thesis": "unit test thesis",
            "expected_holding_days": 5,
            "invalidation_rule": "invalidate on thesis break",
            "stop_rule": "stop at -3%",
            "take_profit_rule": "take profit at +6%",
            "risk_budget_tag": "unit_test",
            "supporting_artifacts": ["artifact_1"],
            "risk_verdict": "approved",
            "approved_at": "2026-04-16T00:00:00Z",
        }
        first = http_json("POST", f"http://127.0.0.1:{self.port}/v1/decisions/execute", decision)
        second = http_json("POST", f"http://127.0.0.1:{self.port}/v1/decisions/execute", decision)
        self.assertEqual(first["status"], "filled")
        self.assertEqual(second["status"], "duplicate_rejected")

    def test_kill_switch_blocks_execution(self):
        http_json(
            "POST",
            f"http://127.0.0.1:{self.port}/v1/admin/kill-switch",
            {"enabled": True, "reason": "unit test block", "updated_at": "2026-04-16T00:00:00Z"},
        )
        decision = {
            "decision_id": "blocked_decision",
            "env": "test",
            "market": "tw_stock",
            "instrument_type": "odd_lot",
            "symbol": "2317",
            "side": "buy",
            "intent": "open",
            "order_style": "limit",
            "price_rule": "limit near last price",
            "quantity_rule": "starter position",
            "thesis": "blocked thesis",
            "expected_holding_days": 5,
            "invalidation_rule": "invalidate on thesis break",
            "stop_rule": "stop at -3%",
            "take_profit_rule": "take profit at +6%",
            "risk_budget_tag": "unit_test",
            "supporting_artifacts": ["artifact_1"],
            "risk_verdict": "approved",
            "approved_at": "2026-04-16T00:00:00Z",
        }
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/v1/decisions/execute",
            data=json.dumps(decision).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as error_ctx:
            urllib.request.urlopen(request)
        self.assertEqual(error_ctx.exception.code, 409)
        http_json(
            "POST",
            f"http://127.0.0.1:{self.port}/v1/admin/kill-switch",
            {"enabled": False, "reason": "", "updated_at": "2026-04-16T00:00:01Z"},
        )


if __name__ == "__main__":
    unittest.main()
