@echo off
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall.ps1" %*
set "CCV_UNINSTALL_RESULT=%errorlevel%"
if not "%CCV_UNINSTALL_RESULT%"=="0" pause
exit /b %CCV_UNINSTALL_RESULT%
