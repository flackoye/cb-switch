@echo off
setlocal
set "_CB_NODE=%CB_NODE_EXE%"
if not defined _CB_NODE set "_CB_NODE=node"
"%_CB_NODE%" "%~dp0buddy.cjs" run %*
exit /b %ERRORLEVEL%
