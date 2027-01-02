# Fretwise engine

Node 24, existing alphaTab, and the existing Remotion renderer. No model runs per file.

`node compile.mjs <local manifest or folder> <private output folder> [limit]` normalizes source positions and writes diagnostics. Text without rhythmic notation is marked as requiring review. Missing measures, tuning, repeats and timing are never synthesized from guesses.

`node audit.mjs <local tab folder> <private checkpoint folder>` audits exact duplicates and structural issues. SQLite commits every 100 inputs, publishes a progress summary every 1,000, and saves milestone summaries every 10,000. Restart the same command to reuse unchanged files and audit changed/new files. Add `--watch` to rescan the folder once a minute. The reports contain filenames and quality metadata, so keep them outside the public repository. Structurally-readable still requires rhythm verification.

`node prepare-score.mjs <local timed score> <private props.json> [track index]` converts a supplied score with timing into the same timeline used by the app, including tempo changes and playback repeats. Full duration is computed from the timeline. The Remotion composition can consume this props file.

`npm test` runs the synthetic normalizer and timing regression suite.


`node practice.mjs <local manifest.json> <private output> [limit] [practice BPM]` produces labeled **source-position practice only**, using equal eighth notes, standard tuning, no capo; it does not restore missing sections or original rhythm.

`node export-batch.mjs <local timed score folder> <private output> [--video]` processes one score at a time, caches by content and engine version, and isolates failures. Audio is synthesized locally; video requires the existing Remotion dependencies. Score props and WAV files stay in the selected private output directory.

## Aligning a tab with a recording

`node prepare-score.mjs <score> <props.json> [track index] --align-wav <recording.wav>` times a score from a matching recording you are authorized to use. The WAV must be 16-bit PCM or 32-bit float, mono or stereo. No network or model is used.

- **Accepted:** `score.tempos` is replaced by the measured tempo map and the full result is stored in `alignment`. Audio position is `tickToMs(tick) + alignment.audioOffsetMs`.
- **Rejected** (silence, wrong recording, wrong length): the written tempos are kept, `alignment.status` is `rejected` with reasons and no timings, and the exit code is 3.
- It cannot be combined with the synthesized WAV output, which follows the written tempo.

From code, `alignTabToAudio({ events, tuning, capo, sourceHash, ticks? }, wavPathOrBytes)` in `src/align.ts` also accepts untimed tabs. `events` is `{ string, fret }[][]` with string 1 the highest. Without `ticks`, onsets are measured but note values and the beat octave are inferred (`rhythmProvenance: 'inferred'`), so `estimatedBpm` can be wrong (by a factor of two, or after a sudden tempo change) even when the onsets are right. Source positions are hashed before and after.

`tempoChangesFromAnchors` in `src/tempo-map.ts` turns any timed ticks into a `TempoMap`. `npm run bench:align -- accuracy|throughput` prints the measurements used in `GF6_ALIGN_REPORT.md`.
