@echo off
setlocal
cd /d "%~dp0"

echo Checking Python 3...
where python >nul 2>&1
if errorlevel 1 (
  echo Python 3 was not found. Please install Python 3 from https://www.python.org/downloads/
  echo Make sure to check "Add python.exe to PATH" during installation.
  pause
  exit /b 1
)

echo Creating virtual environment and installing dependencies...
python -m venv .venv
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\pip.exe" install -r requirements.txt

echo.
echo Setup complete!
echo Double-click Start_Photo_Booth.bat to launch IISPP GradBooth.
echo For Canon EOS M50/77D on Windows:
echo  - Physical shutter: open Canon EOS Utility (save to a folder) and click "Watch folder" in GradBooth.
echo  - Live View: install Canon EOS Webcam Utility and select "Webcam" in GradBooth.
pause
