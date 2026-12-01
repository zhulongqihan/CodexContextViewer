@echo off
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install.ps1" %*
set "CCV_INSTALL_RESULT=%errorlevel%"
if not "%CCV_INSTALL_RESULT%"=="0" pause
exit /b %CCV_INSTALL_RESULT%
