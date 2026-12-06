@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1

if not exist ".venv\Scripts\python.exe" (
    echo 找不到项目的 Python 环境，请先运行 scripts\setup.cmd。
    popd
    pause
    exit /b 1
)

".venv\Scripts\python.exe" -B scripts\start_bridge.py
set "bridge_exit=%errorlevel%"
popd
if not "%bridge_exit%"=="0" (
    echo Bridge 启动或运行失败，请查看上方错误。
    pause
)
exit /b %bridge_exit%
