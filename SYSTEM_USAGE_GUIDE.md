# System Usage Guide

## Overview

This directory is the project root. The default workflow is safe for local validation because `config/defaults.json` sets mock agent mode and the test broker environment.

## Required Tools

- Node.js 20 or newer for the orchestrator and dashboard.
- Python 3.11 or newer for the broker service.
- PowerShell or Command Prompt on Windows for the bundled command files.

No package installation is required for the checked-in test path.

## Starter State

The checked-in seed state is:

- `state/account_state.json`
- `state/broker_env.json`
- `state/kill_switch.json`
- `state/risk_state.json`

Runtime broker files, generated run output, dashboard status files, and logs are intentionally ignored.

## Broker Service

Start the local broker service:

```bat
run_broker_service.cmd
```

Default URL:

```text
http://127.0.0.1:8765
```

Useful endpoints:

```text
GET /health
GET /v1/account
GET /v1/positions
POST /v1/admin/env
POST /v1/admin/kill-switch
POST /v1/decisions/execute
```

The live adapter requires explicit environment variables and still raises a guard error until order mapping is completed.

## Dashboard

Start the dashboard:

```bat
run_dashboard.cmd
```

Default URL:

```text
http://127.0.0.1:8787
```

The dashboard reads generated run artifacts when they exist and displays broker, risk, run, event, and news state.

## Daily Cycle

With the broker service running, execute a mock cycle:

```bat
run_daily_cycle.cmd --agent-mode mock --env test
```

The cycle performs research, fact checking, candidate generation, hard risk checks, broker execution, review, memory update, and summary generation.

## Managed Mode

Start managed local control mode:

```bat
run_system.cmd
```

Managed mode starts the dashboard with control enabled, starts the broker service unless disabled by environment, checks news on an interval, and runs configured session tasks. Review `config/defaults.json` before leaving it running.

## Tests

Focused Node tests:

```bat
node --test tests/orchestrator.test.mjs
```

Focused Python tests:

```bat
python -m unittest discover -s tests -p test_broker_service.py
```

End-to-end validation:

```bat
node --test validation/system_validation.test.mjs
```

## Environment Variables

Use `.env.example` as a checklist. The application reads broker ports, dashboard ports, managed-mode switches, Python path overrides, broker URL overrides, and guarded Sinopac live adapter settings from the environment.

Do not commit a real `.env` file.
