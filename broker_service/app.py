from __future__ import annotations

import json
import os
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from broker_service.adapters import BrokerError, LiveBrokerAdapter, PaperBrokerAdapter, TestBrokerAdapter
from broker_service.models import Decision
from broker_service.store import FileStore


ROOT = Path(__file__).resolve().parents[1]
STATE_DIR = ROOT / "state" / "broker_runtime"
ROOT_STORE = FileStore(ROOT / "state")


def load_json(relative_path: str, fallback):
    return ROOT_STORE.read_json(relative_path, fallback)


def save_json(relative_path: str, payload):
    return ROOT_STORE.write_json(relative_path, payload)


def get_adapter(env_name: str):
    if env_name == "paper":
        return PaperBrokerAdapter(STATE_DIR, env_name)
    if env_name == "test":
        return TestBrokerAdapter(STATE_DIR, env_name)
    if env_name == "live":
        return LiveBrokerAdapter(STATE_DIR, env_name)
    raise BrokerError(f"unsupported_env:{env_name}")


def parse_request_json(handler: BaseHTTPRequestHandler):
    length = int(handler.headers.get("content-length", "0"))
    body = handler.rfile.read(length) if length else b"{}"
    return json.loads(body.decode("utf-8"))


def json_response(handler: BaseHTTPRequestHandler, status: int, payload):
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(raw)))
    handler.end_headers()
    handler.wfile.write(raw)


class BrokerServiceHandler(BaseHTTPRequestHandler):
    server_version = "TradingBrokerService/1.0"

    def do_GET(self):
        parsed = urlparse(self.path)
        broker_env = load_json("broker_env.json", {"active_env": "test"}).get("active_env", "test")
        adapter = get_adapter(broker_env)

        if parsed.path == "/health":
            json_response(self, HTTPStatus.OK, {"ok": True, "active_env": broker_env})
            return
        if parsed.path == "/v1/account":
            json_response(self, HTTPStatus.OK, adapter.get_account_state())
            return
        if parsed.path == "/v1/positions":
            json_response(self, HTTPStatus.OK, adapter.get_positions())
            return
        if parsed.path == "/v1/orders":
            account = adapter.get_account_state()
            json_response(self, HTTPStatus.OK, {"orders": account.get("open_orders", [])})
            return

        json_response(self, HTTPStatus.NOT_FOUND, {"error": "not_found"})

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/v1/admin/kill-switch":
                payload = parse_request_json(self)
                state = load_json("kill_switch.json", {"enabled": False, "reason": "", "updated_at": None})
                state["enabled"] = bool(payload.get("enabled", False))
                state["reason"] = payload.get("reason", "")
                state["updated_at"] = payload.get("updated_at")
                save_json("kill_switch.json", state)
                json_response(self, HTTPStatus.OK, state)
                return

            if parsed.path == "/v1/admin/env":
                payload = parse_request_json(self)
                env_name = payload["active_env"]
                if env_name not in {"paper", "test", "live"}:
                    raise BrokerError("invalid_broker_env")
                save_json("broker_env.json", {"active_env": env_name, "allowed_envs": ["paper", "test", "live"]})
                json_response(self, HTTPStatus.OK, {"active_env": env_name})
                return

            if parsed.path == "/v1/decisions/execute":
                kill_switch = load_json("kill_switch.json", {"enabled": False})
                if kill_switch.get("enabled"):
                    json_response(self, HTTPStatus.CONFLICT, {"error": "kill_switch_enabled", "reason": kill_switch.get("reason", "")})
                    return

                payload = parse_request_json(self)
                decision = Decision.from_dict(payload)
                broker_env = load_json("broker_env.json", {"active_env": "test"}).get("active_env", "test")

                if decision.env != broker_env:
                    json_response(self, HTTPStatus.CONFLICT, {
                        "error": "env_mismatch",
                        "decision_env": decision.env,
                        "active_env": broker_env,
                    })
                    return

                if broker_env == "live":
                    risk_state = load_json("risk_state.json", {"live_account_whitelist": []})
                    if not decision.risk_verdict.startswith("approved"):
                        json_response(self, HTTPStatus.CONFLICT, {"error": "live_requires_approved_risk_verdict"})
                        return
                    if os.getenv("SINOPAC_LIVE_ACCOUNT") not in set(risk_state.get("live_account_whitelist", [])):
                        json_response(self, HTTPStatus.CONFLICT, {"error": "live_account_not_whitelisted"})
                        return

                adapter = get_adapter(broker_env)
                result = adapter.execute_decision(decision)
                json_response(self, HTTPStatus.OK, result.to_dict())
                return

            json_response(self, HTTPStatus.NOT_FOUND, {"error": "not_found"})
        except BrokerError as exc:
            json_response(self, HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except Exception as exc:
            json_response(self, HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    def log_message(self, format: str, *args):
        return


def main():
    port = int(os.getenv("BROKER_SERVICE_PORT", "8765"))
    server = ThreadingHTTPServer(("127.0.0.1", port), BrokerServiceHandler)
    print(f"Broker service listening on http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
