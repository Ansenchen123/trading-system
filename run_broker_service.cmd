@echo off
setlocal
pushd "%~dp0"
python -m broker_service.app %*
popd
