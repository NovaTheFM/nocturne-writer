import { serve } from '../toolbar/serve.mjs';
import { execFile } from 'node:child_process';

const server = await serve(5197, 'board');
const url = 'http://127.0.0.1:' + server.address().port + '/';
console.log(url);
if (process.argv.includes('--open')) execFile('explorer.exe', [url], { windowsHide: true });
