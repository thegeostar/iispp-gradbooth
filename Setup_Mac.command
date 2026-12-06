#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v brew >/dev/null 2>&1; then
  echo "Installing Homebrew..."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fi

echo "Installing Python, gphoto2, qrencode, and rclone..."
brew install python gphoto2 qrencode rclone

PYTHON_BIN="$(brew --prefix python)/bin/python3"
if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BIN="$(command -v python3)"
fi

echo "Creating virtual environment and installing Python packages..."
"$PYTHON_BIN" -m venv .venv
./.venv/bin/pip install --upgrade pip
./.venv/bin/pip install -r requirements.txt

chmod +x "$SCRIPT_DIR/Setup_Mac.command" "$SCRIPT_DIR/Start_Photo_Booth.command"
ln -sf "$SCRIPT_DIR/Start_Photo_Booth.command" "$HOME/Desktop/Start Photo Booth.command"

echo ""
echo "Setup complete!"
echo "1. Double-click 'Start Photo Booth.command' on your Desktop to launch."
echo "2. Open Settings in the booth app to connect Google Drive."
echo "3. Plug in the Canon camera via USB and test a shot before the event."
read -r -p "Press Enter to close..."
