@echo off
setlocal
pushd "%~dp0"
set "LOCK_FILE=%CD%\state\control_manager.lock"

powershell.exe -NoProfile -Command "$lockPath = '%LOCK_FILE%'; if (-not (Test-Path $lockPath)) { exit 0 }; $lock = Get-Content -Raw $lockPath | ConvertFrom-Json; if (-not $lock.pid) { exit 0 }; if (Get-Process -Id $lock.pid -ErrorAction SilentlyContinue) { exit 23 }; exit 0"
if errorlevel 23 (
  echo System is already running. Do not start a second instance.
  popd
  exit /b 1
)

set CONTROL_MODE=1
set OPEN_BROWSER=1
node ".\\dashboard\\server.mjs" %*
popd
