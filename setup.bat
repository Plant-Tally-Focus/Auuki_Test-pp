@echo off
cd /d "%~dp0"
py -3 -c "import sys; sys.exit(sys.version_info < (3, 12))" 2>nul
if errorlevel 1 (
    echo Python 3.12 or newer is needed: https://www.python.org/downloads/
    pause
    exit /b 1
)
if not exist .venv py -3 -m venv .venv
.venv\Scripts\python -m pip install --upgrade -r helper\requirements.txt
if errorlevel 1 (
    pause
    exit /b 1
)
.venv\Scripts\python helper\setup.py
pause
