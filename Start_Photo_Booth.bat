@echo off
setlocal
cd /d "%~dp0"

if exist ".git" (
  where git >nul 2>&1
  if not errorlevel 1 (
    git pull --ff-only >nul 2>&1
  )
)

set "PYTHON_BIN=python"
if exist ".venv\Scripts\python.exe" (
  set "PYTHON_BIN=.venv\Scripts\python.exe"
)

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:8000"
"%PYTHON_BIN%" "%~dp0app.py"
if errorlevel 1 (
  echo.
  echo GradBooth stopped with an error.
  pause
)
