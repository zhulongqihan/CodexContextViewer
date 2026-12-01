@echo off
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0ViewerCLI.ps1" %*
exit /b %errorlevel%
