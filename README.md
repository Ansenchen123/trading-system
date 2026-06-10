# trading-system
![CI](https://github.com/Ansenchen123/trading-system/actions/workflows/ci.yml/badge.svg)

An automated Taiwan equities workflow with a Node.js orchestrator, a Python broker service, a local dashboard, and focused tests around the decision and execution boundary.

This project is not a production trading bot. Paper and test environments are file-backed. The live broker adapter is intentionally guarded: real account onboarding, order mapping, certificate handling, and final live execution approval must be completed and reviewed before use.

## Screenshot

![Trading system dashboard overview](docs/screenshots/dashboard.png)

## Architecture

- `orchestrator/` runs daily, analysis, and emergency cycles.
- `broker_service/` exposes the local HTTP execution API for paper, test, and guarded live environments.
- `dashboard/` serves the local operator dashboard and optional managed control loop.
- `tests/` contains focused Node and Python tests for contracts, risk rules, broker guardrails, and dashboard control helpers.
- `validation/system_validation.test.mjs` provides the retained end-to-end validation harness.
- `config/defaults.json` stores market, broker, risk, session, news, and workflow defaults.
- `state/account_state.json`, `state/broker_env.json`, `state/kill_switch.json`, and `state/risk_state.json` are starter state files.

See `ARCHITECTURE_DIAGRAM.txt`, `SYSTEM_USAGE_GUIDE.md`, and `EXPORT_REPORT.md` for operating details and export review notes.

## Running Locally

Run commands from this directory on Windows.

Start the broker service:

```bat
run_broker_service.cmd
```

Start the dashboard:

```bat
run_dashboard.cmd
```

Run one mock daily cycle after the broker service is listening:

```bat
run_daily_cycle.cmd --agent-mode mock --env test
```

Start the managed local dashboard/control process:

```bat
run_system.cmd
```

Managed mode uses `config/defaults.json`. Review those settings before relying on scheduled cycles.

## Testing

Run the focused Node tests:

```bat
node --test tests/orchestrator.test.mjs
```

Run the Python broker-service tests:

```bat
python -m unittest discover -s tests -p test_broker_service.py
```

Run the broader validation harness:

```bat
node --test validation/system_validation.test.mjs
```

The validation harness is retained because it runs against a temporary workspace and verifies mock daily cycles, analysis cycles, emergency handling, broker guardrails, news monitoring, and dashboard APIs without requiring generated run artifacts to be checked in.

## Export Notes

The public tree intentionally excludes generated run output, logs, caches, dependency folders, local environment files, and non-executable legacy reference material.

## 摘要

`trading-system` 是台股自動化交易工作流程範本，包含 Node.js 編排器、Python broker service、本地 dashboard、單元測試與端到端驗證。預設使用 mock/test/paper 流程；live broker 邊界已加上保護，真實帳戶、憑證與下單欄位仍需人工完成與審查後才可使用。
