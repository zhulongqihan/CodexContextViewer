@echo off
call "%~1" >nul
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /utf-8 /O2 /EHsc /W4 /WX /MT "%~2" /link /OUT:"%~3" ole32.lib oleaut32.lib user32.lib
