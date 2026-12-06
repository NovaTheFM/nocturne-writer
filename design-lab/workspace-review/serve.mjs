import { createServer } from 'node:http';
import { cp, mkdir, readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const reviewRoot = fileURLToPath(new URL('./', import.meta.url));
const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const snapshot = resolve(reviewRoot, 'dist', 'app');
const host = '127.0.0.1';
const port = Number(process.argv[2] || 5187);
await mkdir(snapshot, { recursive: true });
await Promise.all(['index.html', 'src', 'reaper_photo'].map(file =>
  cp(resolve(projectRoot, file), resolve(snapshot, file), { recursive: true }),
));

const appHtml = (await readFile(resolve(snapshot, 'index.html'), 'utf8')).replace(
  /<script type="module" src="\.\/src\/main\.js[^"]*"><\/script>/,
  '<script type="module" src="/__review/bridge.mjs"></script>',
);
const reviewFiles = new Set(['index.html', 'review.css', 'review.js', ...[
  'manrope-regular.ttf', 'manrope-bold.ttf', 'playfair-regular.ttf', 'boxicons.woff2',
].map(file => `assets/${file}`)]);
const harnessFiles = new Set(['bridge.mjs', 'fixtures.mjs', 'improvements.mjs', 'improvements.css']);
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp',
  '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
};
let origins;

async function render(req, res, review) {
  const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1);
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  if (review && path === '__review/origins.json') {
    return res.writeHead(200, { 'Content-Type': mime['.json'], 'Cache-Control': 'no-store' }).end(JSON.stringify(origins));
  }
  if (!review && (!path || path === 'index.html')) {
    return res.writeHead(200, {
      'Content-Type': mime['.html'], 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'",
    }).end(appHtml);
  }
  let file;
  if (review) {
    if (!reviewFiles.has(path || 'index.html')) return res.writeHead(404).end();
    file = resolve(reviewRoot, path || 'index.html');
  } else if (path.startsWith('__review/')) {
    const name = path.slice('__review/'.length);
    if (!harnessFiles.has(name)) return res.writeHead(404).end();
    file = resolve(reviewRoot, name);
  } else {
    file = resolve(snapshot, path);
    if (!file.startsWith(snapshot + sep)) return res.writeHead(404).end();
  }
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Content-Length': info.size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

function start(localPort, review = false) {
  const server = createServer((req, res) => void render(req, res, review).catch(() => {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }));
  return new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(localPort, host, () => done(`http://${host}:${server.address().port}`));
  });
}

const before = await start(0);
const after = await start(0);
const review = await start(port, true);
origins = { review, before, after };
console.log(review);
