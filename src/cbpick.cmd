@echo off
setlocal
set "_CB_NODE=%CB_NODE_EXE%"
if not defined _CB_NODE set "_CB_NODE=node"
set "_CB_VIEW="
if /i "%~1"=="manage" set "_CB_VIEW=manage"
if /i "%~1"=="settings" set "_CB_VIEW=settings"
if /i "%~1"=="rename" set "_CB_VIEW=rename %~2"
"%_CB_NODE%" "%~dp0buddy.cjs" menu %_CB_VIEW%
set "_CB_RC=%ERRORLEVEL%"
if not "%_CB_RC%"=="0" (
  echo.
  echo [CB Switch] Exited with code %_CB_RC%. See "%~dp0switch.log"
  pause
)
exit /b %_CB_RC%
