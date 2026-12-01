@echo off
call "%~1" >nul
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /W4 /WX /MT /LD "%~2" /link /OUT:"%~3" /IMPLIB:"%CD%\ContextViewer.Identity.Native.lib" ole32.lib oleaut32.lib user32.lib
