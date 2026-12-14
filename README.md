# PrepCue

A small, private mobile PWA I built for interview prep on my iPhone. It listens to a question (or takes typed input) and returns quick, grounded talking points based on my own resume and role notes, with no backend server and no personal data stored in GitHub or Vercel.

## How it works

- Your `resume.md`, `role.md`, and Gemini API key stay on your phone in `localStorage`.
- Audio (`audio/mp4`) or text goes straight from Safari to Google's `gemini-3.5-flash-lite` API over HTTPS.
- Includes tap-to-listen and hands-free auto-pause modes with speaker-context filtering.
- Built-in spend cap (default \$10.00) and optional request limit so API usage stays predictable.
- Installable to the iPhone Home Screen with dark mode and Screen Wake Lock.

## Deploying to Vercel

1. Import this repository in [vercel.com/new](https://vercel.com/new) with **Framework Preset: Other** (no build step or env vars needed).
2. Open the deployed URL in iPhone Safari and tap **Share -> Add to Home Screen**.
3. Open **Settings**, add your Gemini API key, and import or paste your `resume.md` and `role.md`.

## Running locally

```bash
python3 -m http.server 8080
```

Then open [http://localhost:8080](http://localhost:8080).
