# IISPP Graduation Photo Booth

Photobooth web application for IISPP seniors. Deployable on **Vercel + Postgres** for cross-laptop team sync (Windows, macOS, Linux) with a server-enforced team password (`123456`) and passwordless senior QR downloads (`/share/<token>`), plus local Canon USB camera support (`gphoto2` + `libgphoto2`) for Canon EOS M50 and Canon EOS 77D.

## Deploy Website (Vercel + Free Postgres Database)

1. Go to https://vercel.com/new and import `thegeostar/iispp-gradbooth` from GitHub.
2. In your Vercel project dashboard, open **Storage -> Create Database -> Neon Postgres** and link it to the project (sets `POSTGRES_URL` / `DATABASE_URL` automatically).
3. Optional: add Environment Variable `TEAM_PASSWORD` if you want to change the default team password (`123456`).
4. Click **Deploy**.

### How Access & Sync Work

- **Team Login (`123456`)**: Random visitors only see the password screen. Teammates enter `123456` once to unlock the booth, sessions, and roster, and all photos sync automatically across teammates' laptops.
- **Passwordless Senior QR (`/share/<token>`)**: Saving a frame generates a unique unguessable share link. Seniors scan the QR code on 4G/5G to download their framed photo and individual shots without any password.

## Connecting Canon EOS M50 / 77D (Windows, macOS, Linux)

- **Windows & macOS (Zero-Install Website)**:
  - **Physical shutter auto-import**: Open **Canon EOS Utility** to save shots to a folder on the laptop, then click **Watch folder** in the Booth bar (Chrome/Edge) and select that folder.
  - **Live view**: Install **Canon EOS Webcam Utility** and choose **Webcam** in the Booth source selector.
- **Local Canon USB Server (`gphoto2`)**:
  - **macOS**: Double-click [`Setup_Mac.command`](Setup_Mac.command) once, then **Start Photo Booth.command** on your Desktop.
  - **Windows**: Double-click [`Setup_Windows.bat`](Setup_Windows.bat) once, then [`Start_Photo_Booth.bat`](Start_Photo_Booth.bat).
  - **Linux**: `sudo apt install -y gphoto2 libqrencode4 && pip install -r requirements.txt && python3 app.py`.
  - Optional: open **Settings** on the hosted website and click **Check local bridge** (`http://127.0.0.1:8000`), or enter your Vercel URL in **Cloud Booth URL** on the local server to push Canon USB shots straight into the team database.

## Self-Check

```bash
python3 test_booth.py
npm test
```
