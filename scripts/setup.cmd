@echo off
setlocal
cd /d "%~dp0.."
if not exist ".cache\tmp" mkdir ".cache\tmp"
if errorlevel 1 exit /b 1
set "TEMP=%CD%\.cache\tmp"
set "TMP=%TEMP%"
set "PIP_CACHE_DIR=%CD%\.cache\pip"
set "PIP_DISABLE_PIP_VERSION_CHECK=1"
set "npm_config_cache=%CD%\.cache\npm"
if not exist "reference\krita-ai-diffusion\.git" if not exist "reference\krita-ai-diffusion\SOURCE_REVISION" (
    git clone --recurse-submodules --branch v1.53.0 https://github.com/Acly/krita-ai-diffusion.git reference/krita-ai-diffusion
    if errorlevel 1 exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
    if not defined PSAI_PYTHON (
        python -m venv .venv
    ) else (
        "%PSAI_PYTHON%" -m venv .venv
    )
    if errorlevel 1 exit /b 1
)
.venv\Scripts\python.exe -m pip install -r requirements.txt
if errorlevel 1 exit /b 1
.venv\Scripts\python.exe scripts\prepare_core.py
if errorlevel 1 exit /b 1
if /i "%~1"=="--bridge-only" exit /b 0
call npm ci --ignore-scripts --no-audit --no-fund
if errorlevel 1 exit /b 1
call npm run build
exit /b %errorlevel%
