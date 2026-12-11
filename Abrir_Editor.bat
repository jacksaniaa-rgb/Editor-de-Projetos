@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PY=E:\MotionForge\Python312\python.exe"
if not exist "%PY%" set "PY=python"

if "%~1"=="" (
  "%PY%" servidor_editor.py --open
) else (
  "%PY%" servidor_editor.py --projeto "%~1" --open
)
