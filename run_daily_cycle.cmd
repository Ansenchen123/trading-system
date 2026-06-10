@echo off
setlocal
pushd "%~dp0"
node ".\\orchestrator\\run_daily_cycle.mjs" %*
popd
