// Render with a browser that is already installed, so Remotion does not download its own.
// Usage: node scripts/render.mjs stills | video
import { execFileSync } from 'node:child_process';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const browser = [
  process.env.REEL_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => p && existsSync(p));
if (!browser) throw new Error('No Chrome or Edge found; set REEL_BROWSER to the executable path.');

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/@remotion/cli/remotion-cli.js', import.meta.url));
const remotion = (command, out, props, extra = []) => {
  const started = Date.now();
  execFileSync(process.execPath, [cli, command, 'src/index.ts', 'Reel', out, `--props=${props}`, `--browser-executable=${browser}`, '--chrome-mode=chrome-for-testing', ...extra], { cwd: root, stdio: 'inherit' });
  console.log(`${out}: ${statSync(resolve(root, out)).size} bytes in ${((Date.now() - started) / 1000).toFixed(1)} s`);
};

if (process.argv[2] === 'full') {
  const [, , , props, out] = process.argv;
  if (!props || !out) throw new Error('Usage: node scripts/render.mjs full <props.json> <output.mp4>');
  const input = resolve(props);
  const data = JSON.parse(readFileSync(input, 'utf8'));
  if (!data.score) throw new Error('Full export requires timed score props');
  remotion('render', resolve(out), input, ['--codec=h264', '--concurrency=1', ...(data.audioFile ? ['--public-dir='+dirname(input)] : ['--muted'])]);
} else if (process.argv[2] === 'video') {
  // Starts two beats before the Am -> C change so the clip shows a chord switch.
  remotion('render', '../shots/reel_preview_3s.mp4', 'props/am-video.json', ['--muted', '--codec=h264', '--concurrency=1']);
} else {
  remotion('still', '../shots/reel_frame_am.png', 'props/am.json', ['--frame=10']);
  remotion('still', '../shots/reel_frame_barre_f.png', 'props/barre.json', ['--frame=10']);
}


