# IISPP Graduation Photo Booth

Photobooth web application for IISPP seniors. Works both as a **hosted website (GitHub Pages / Vercel)** on Windows, macOS, and Linux with zero installation, and as a **local Canon USB booth server** (`gphoto2` + `libgphoto2`) for Canon EOS M50 and Canon EOS 77D.

## Hosted Website (Zero Install — Windows & macOS)

Live site (deployed automatically via GitHub Actions):
**https://thegeostar.github.io/iispp-gradbooth/**

In hosted mode, all framing (8 layouts, 5 IISPP styles), QR code generation, CSV/ZIP export, and local persistence (IndexedDB) run directly inside the browser.

### Team Photo Sync & Optional Passcode Lock

Organizers on different laptops can share and sync sessions and photos privately through your Google Drive Apps Script bridge:

1. Open [`google_drive_apps_script.gs`](google_drive_apps_script.gs) (or click **Copy Apps Script** in **Settings**).
2. Optional: set `var TEAM_PASSCODE = 'YOUR_PASSCODE';` near the top of the script so only team members with the passcode can sync or download team photos. (Synced raw photos are stored in a private `_GradBooth_Sync` folder without public link sharing; only finished QR collages get public links for students.)
3. Go to https://script.google.com -> **New project**, paste the script, save, and **Deploy -> New deployment -> Web app** (**Execute as: Me**, **Who has access: Anyone**).
4. Paste the Web App URL into **Settings** in GradBooth (and enter the same Team Passcode if you set one), then click **Test connection** and **Save settings**.
5. Click **Copy Team Link** in **Settings** and send that link to your teammates. Opening it auto-configures the website on their Windows or macOS laptop.

### Using Canon EOS M50 / 77D from the Hosted Website

- **Physical Shutter Auto-Import (Windows & macOS, Chrome/Edge)**: Open **Canon EOS Utility** and set it to save shots to a folder on the computer. In GradBooth, click **Watch folder** and select that folder. Every photo taken directly on the camera shutter imports automatically into the active session.
- **Browser Live View (Windows & macOS)**: Install **Canon EOS Webcam Utility**, then pick **Webcam** in GradBooth's source selector (use the second dropdown next to it to switch between the laptop camera and Canon).
- **Drag & Drop / Upload**: Drop JPEG/PNG photos anywhere onto the booth stage, or click **Upload photo**.

---

## Local Canon USB Mode (Direct `gphoto2` Live View + Physical Shutter)

Run the local Python server when you want simultaneous `TFT + PC` Live View and direct physical shutter capture over USB without Canon EOS Utility:

- **macOS**: Double-click [`Setup_Mac.command`](Setup_Mac.command) once, then double-click **Start Photo Booth.command** on your Desktop.
- **Windows**: Double-click [`Setup_Windows.bat`](Setup_Windows.bat) once, then double-click [`Start_Photo_Booth.bat`](Start_Photo_Booth.bat).
- **Linux (Ubuntu/Debian)**:
  ```bash
  sudo apt update && sudo apt install -y gphoto2 libqrencode4
  pip install -r requirements.txt
  python3 app.py
  ```

Open **http://localhost:8000** (or keep using the hosted website and click **Check local bridge** in **Settings** to connect to `http://127.0.0.1:8000`).

### Self-Check

```bash
python3 test_booth.py
```
