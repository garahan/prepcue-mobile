# PrepCue — Private Mobile PWA (Zero-Server, On-Device CV)

Standalone iPhone/mobile Progressive Web App (PWA) designed to deploy to **Vercel** in 60 seconds with **zero personal data in GitHub or Vercel**:

- **Your CV (`resume.md`, `role.md`) and Gemini API key stay 100% on your iPhone** (`localStorage`).
- **Zero backend server:** Streams audio/text directly over HTTPS from your iPhone to Google's `gemini-3.5-flash-lite` API (CORS-enabled).
- **Hard Spend Cap:** Built-in pre-flight \$10.00 spending cap (conservative ~15% padded rates) + optional request cap.
- **Native iPhone Audio Capture:** Sends recorded `audio/mp4` directly to Gemini's native audio modality (EN / JA / RU, no Whisper server required), with both **Tap to Listen → Tap to Answer** and **Auto-Pause** modes.
- **Home Screen Icon:** Add via Safari → Share → **Add to Home Screen** for full-screen dark mode + Screen Wake Lock.

## Deploy to Vercel (3 Steps)

1. Push this folder to a new **GitHub** repository (it contains zero personal data or keys).
2. Import that repository in [vercel.com/new](https://vercel.com/new) → **Framework Preset: Other** → click **Deploy** (no build command or environment variables needed).
3. On your **iPhone Safari**:
   - Open your deployed `https://<your-app>.vercel.app` URL.
   - Tap **Share → Add to Home Screen** → open the **PrepCue** icon.
   - Tap the **⚙️ Settings** icon → paste your Gemini API key and import/paste your `resume.md` & `role.md` (e.g., AirDrop both `.md` files from your Mac to iPhone Files, then tap **Import File**).

## Local Preview on Mac
```bash
python3 -m http.server 8080
```
Then open `http://localhost:8080` in Safari/Chrome.
