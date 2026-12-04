@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 exit /b 1
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" -B scripts\install_ccx.py %*
) else (
    python -B scripts\install_ccx.py %*
)
set "install_result=%errorlevel%"
if /i not "%PSAI_UNATTENDED%"=="1" pause
exit /b %install_result%
