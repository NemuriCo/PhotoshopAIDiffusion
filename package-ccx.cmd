@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 exit /b 1
set "npm_config_cache=%CD%\.cache\npm"
call npm run build
if errorlevel 1 exit /b 1
if exist ".venv\Scripts\python.exe" (
    set "package_python=.venv\Scripts\python.exe"
) else (
    set "package_python=python"
)
"%package_python%" -B scripts\package_ccx.py
if errorlevel 1 exit /b 1
"%package_python%" -B scripts\compare_ui.py --current
exit /b %errorlevel%
