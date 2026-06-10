@echo off
setlocal
pushd "%~dp0"
node ".\\dashboard\\server.mjs" %*
popd
