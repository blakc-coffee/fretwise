# Fretwise

An interactive guitar practice app with synchronized tablature, a cinematic Three.js fretboard, suggested finger positions and guitar playback. Built with React, Vite, TypeScript and alphaTab.

[Live demo](https://fretwise-ru8e.onrender.com) · [Watch the original Evening Bridge demo](docs/demo/evening-bridge.mp4)

![Fretwise fretboard and practice controls](docs/images/desktop.png)

## Features

- 3D fretboard, chord diagrams, scrolling tablature and suggested hand poses.
- Playback speed, loops, string vibration, slides, hammer-ons, pull-offs and bends.
- Local Guitar Pro, MusicXML, MIDI, text-tab and tab-image imports with offline OCR.
- Chord finder, electric/acoustic skins and a sharded local song catalogue.
- Deterministic timing, local WAV alignment, SQLite batch checkpoints and on-demand vertical video exports.

## Run locally

Requires Node 24 and npm.

```bash
cd app
npm ci
npm run dev
```

Use `?practice=1` for the original exercises. The private catalogue is optional and is served only by the local development or preview server. Put authorized local material in the private catalogue workflow described by `app/scripts/build-catalog.mjs`.

## Development

| Command | Purpose |
| --- | --- |
| `cd app && npm run build` | Type-check and build the app |
| `cd app && node scripts/check.mjs` | Score, timeline and playback checks |
| `cd app && node scripts/check-image.mjs` | Tab-image parser checks |
| `cd engine && npm test` | Timing, parser, alignment and batch tests |

- [`engine/`](engine/README.md) — timing, alignment, quality auditing and resumable batch processing.
- [`reel-export/`](reel-export/README.md) — local 9:16 video export using Remotion. Review its license terms before commercial use.

## Timing and data

Structured scores provide written rhythmic timing. The aligner can use a matching authorized local recording to estimate performance timing; it has been tested with synthetic audio and score-generated WAVs. Plain tabs without durations have estimated practice timing. Fingerings are suggestions where the score does not specify them.

The repository contains original practice material and generic code. Private catalogues, user scores and audio recordings remain local. The bundled chord data attribution is in [CHORDS-DB-LICENSE.txt](app/public/CHORDS-DB-LICENSE.txt).
