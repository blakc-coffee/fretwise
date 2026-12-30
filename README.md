# Fretwise

An interactive guitar-learning player that shows where to place your fingers, which strings to play, and what comes next.

**[Live website](https://fretwise-ru8e.onrender.com)**

![Desktop guitar practice view](docs/images/desktop.png)

## Features

- Animated perspective fretboard, glowing strings and upcoming finger positions.
- Current and next chord diagrams, synchronized tablature and note highway.
- Adjustable playback speed, looping, metronome and left-handed view.
- Guitar Pro, MusicXML, alphaTex and MIDI support, processed locally in the browser.

<img src="docs/images/mobile.png" width="260" alt="Mobile guitar practice view">

## Stack

React 19, TypeScript, Vite, alphaTab, SVG, Canvas and Web Audio. The player is entirely client-side, with an optional browser-local MIDI fingering solver and offline PWA support.

## Run locally

Requires Node.js 24.

    cd app
    npm ci
    npm run dev

Production: `npm run build` builds to `app/dist`. The Render static site uses the `app` root, `npm ci && npm run build`, and `dist` as the publish directory.

The screenshots show an original exercise used for player testing. Commercial song recordings and tabs are not bundled; users supply material they are entitled to use. The current visual neck is a perspective SVG rendering. More realistic electric and acoustic skins are planned.