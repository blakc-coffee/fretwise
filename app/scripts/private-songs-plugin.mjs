import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const isSmoke = process.argv.some((a) => /smoke\.mjs$/i.test(a));

export function privateSongs() {
  const indexPath = resolve(root, '../../_private_songs/catalog/index.json');
  const shardsDir = resolve(root, '../../_private_songs/catalog/shards');
  const distHtml = resolve(root, '../dist/index.html');
  const payload = () => {
    if (isSmoke || !existsSync(indexPath)) return '';
    const idx = readFileSync(indexPath, 'utf8').replace(/<\/script/gi, '<\\/script');
    return `<script>window.__FW_CATALOG_INDEX__=${idx};</script>`;
  };
  const serveShard = (req, res, next) => {
    if (isSmoke || !req.url?.startsWith('/_private_songs/catalog/shards/')) return next();
    const name = req.url.split('?')[0].slice('/_private_songs/catalog/shards/'.length);
    if (!/^[a-f0-9]{1,8}\.json$/i.test(name)) return next();
    const fp = resolve(shardsDir, name);
    if (!existsSync(fp)) return next();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(readFileSync(fp, 'utf8'));
  };

  return {
    name: 'private-songs-local',
    transformIndexHtml(html, ctx) {
      if (!ctx?.server) return html;
      const tag = payload();
      return tag ? html.replace('</head>', `${tag}</head>`) : html;
    },
    configureServer(s) {
      s.middlewares.use(serveShard);
    },
    configurePreviewServer(s) {
      s.middlewares.use(serveShard);
      s.middlewares.use((req, res, next) => {
        const url = req.url?.split('?')[0];
        if ((url !== '/' && url !== '/index.html') || isSmoke || !existsSync(indexPath) || !existsSync(distHtml)) return next();
        const tag = payload();
        const html = readFileSync(distHtml, 'utf8').replace('</head>', `${tag}</head>`);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(html);
      });
    },
  };
}
