@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PY=E:\MotionForge\Python312\python.exe"
if not exist "%PY%" set "PY=python"

if "%~1"=="" (
  echo Arraste a pasta do cliente sobre este arquivo ou passe o caminho como parametro.
  pause
  exit /b 1
)

"%PY%" gerar_projeto.py "%~1" --abrir
if errorlevel 1 (
  echo.
  echo Ocorreu um erro ao gerar o projeto.
  pause
)
