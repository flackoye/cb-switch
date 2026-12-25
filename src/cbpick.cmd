@echo off
setlocal
set "_CB_NODE=%CB_NODE_EXE%"
if not defined _CB_NODE set "_CB_NODE=node"
"%_CB_NODE%" "%~dp0buddy.cjs" menu
set "_CB_RC=%ERRORLEVEL%"
if not "%_CB_RC%"=="0" (
  echo.
  echo [CB Switch] Exited with code %_CB_RC%. See "%~dp0switch.log"
  pause
)
exit /b %_CB_RC%
