# Vertical video export

A local 1080×1920, 30 FPS Remotion renderer that consumes Fretwise's score timelines. It reuses the app's fretboard and chord-box components, and supports a local frame-synchronized scene via `CinematicFrame.tsx`.

## Setup

Install the app and renderer dependencies separately.

```bash
cd app
npm ci
cd ../reel-export
npm ci
npm run typecheck
```

From the repository root, prepare the original practice score and audio:

```bash
node engine/prepare-score.mjs app/src/presets/0-evening-bridge.alphatex _private_demo/score.json 0 _private_demo/audio.wav
node reel-export/scripts/render.mjs full _private_demo/score.json _private_demo/preview.mp4
```

The renderer derives video duration from the score's tempo map. Optional local score audio is synchronized to the same timeline. A `durationFrames` prop can cap the preview. Use only local scores and audio you have the right to use. Keep exported private material outside tracked paths.

`REEL_BROWSER` can point to an installed Chrome or Edge executable. Render concurrency defaults to one. Remotion has its own [licensing terms](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md); check them before commercial use. The pinned dependency version is 4.0.552.
