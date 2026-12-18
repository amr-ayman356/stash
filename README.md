# Stash

A small installable web app (PWA) that runs entirely on the phone: download files, manage them, play them, and make ringtones.

## What it does

- **Download** — paste a link. Direct file URLs are saved into the app's own storage with progress, cancel and resume. When the server supports byte ranges, the file is fetched as parallel range requests and the pieces are joined in order.
- **Files** — folders, search, type filters, sort by size or date, delete, open in the player.
- **Player** — video and audio, speed 0.5×–2×, repeat, ±10 s, remembers the last position.
- **Tools** — video → WAV audio, ringtone trimmer with a waveform and start/end handles, video → MP4 (records in real time).
- **Browser** — an in-app pane for sites that allow framing, with an "open outside" path for the ones that do not.
- **Settings** — Arabic (RTL) and English, four themes including full black, PIN lock plus fingerprint (WebAuthn) when the device supports it.

## What it does not do

No downloading from YouTube, TikTok, Instagram or Facebook. That needs a server; this app has none.

## Storage and privacy

No analytics, no trackers, no server. Files live in IndexedDB on the device. The only third-party request the app can make is none: every feature is local.

## Run locally

Serve the folder over HTTP (service workers need it) and open it:

```
python3 -m http.server 8000
```
