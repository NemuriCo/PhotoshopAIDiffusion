@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 exit /b 1
set "npm_config_cache=%CD%\.cache\npm"
call npm run build
if errorlevel 1 exit /b 1
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" scripts\package_ccx.py
) else (
    python scripts\package_ccx.py
)
exit /b %errorlevel%
