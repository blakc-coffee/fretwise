// Vite plugin: fills dist/sw.js with the files this build actually produced, so no hashed name is written by hand.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export function precache() {
  let out = '';
  return {
    name: 'fretwise-precache',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => relative(out, join(f.parentPath, f.name)).replaceAll('\\', '/'))
        .sort();
      const hash = (list) => {
        const h = createHash('sha256');
        for (const f of list) h.update(f).update(readFileSync(join(out, f)));
        return h.digest('hex').slice(0, 10);
      };
      const media = files.filter((f) => /^(font|soundfont|ocr)\//.test(f));
      const shell = files.filter((f) => !media.includes(f) && f !== 'sw.js');
      const sw = readFileSync(join(out, 'sw.js'), 'utf8');
      writeFileSync(
        join(out, 'sw.js'),
        sw
          .replace('__VERSION__', hash([...shell, 'sw.js']))
          .replace('__MEDIA_VERSION__', hash(media))
          .replace('/*__PRECACHE__*/', shell.map((f) => JSON.stringify(f)).join(', ')),
      );
    },
  };
}
