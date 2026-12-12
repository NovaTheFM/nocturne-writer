import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const mime = { css:'text/css', js:'text/javascript', mjs:'text/javascript', json:'application/json', svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf', wasm:'application/wasm', mp3:'audio/mpeg' };

export async function serve(port = 5196, preview = 'toolbar') {
  if (!['board','toolbar'].includes(preview)) throw Error('Unknown preview');
  const html = (await readFile(resolve(root, 'index.html'), 'utf8'))
    .replace('<html lang="en">', '<html lang="ru" data-skip-preloader data-skip-tutorial data-lab-loading>')
    .replace('<title>Nocturne Writer</title>', `<title>Nocturne · ${preview === 'board' ? 'Рабочая область' : 'Верхняя панель'}</title>`)
    .replace('</head>', `<link rel="stylesheet" href="/lab/${preview}.css"></head>`)
    .replace(/<script type="module" src="\.\/src\/main\.js[^"]*"><\/script>/, `<script type="module" src="/lab/${preview}.mjs"></script>`);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers.host !== '127.0.0.1:' + server.address().port || !['HEAD','GET'].includes(req.method)) return res.writeHead(403).end();
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      if (path === '/' || path === '/index.html') return res.writeHead(200, { 'Content-Type':'text/html; charset=utf-8' }).end(html);
      const lab = /^\/lab\/[a-z-]+\.(mjs|css|svg)$/.test(path);
      const folder = lab ? 'design-lab/' + preview : path.split('/')[1];
      if (!lab && !['src','reaper_photo'].includes(folder)) return res.writeHead(404).end();
      const base = resolve(root, folder);
      const file = await realpath(resolve(base, path.split('/').slice(2).join('/')));
      const type = mime[extname(file).slice(1)];
      if (!type || !file.startsWith(base + sep)) return res.writeHead(404).end();
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type':type }).end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', done));
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await serve(Number(process.argv[2] || 5196));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  console.log(url);
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const { execFile } = await import('node:child_process');
    execFile('explorer.exe', [url], { windowsHide: true });
  }
}
