import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { historyExports } from './editor-history-exports.mjs';

await build({
  entryPoints: ['src/editor/nocturne-tiptap-entry.js'],
  outfile: 'src/vendor/tiptap/nocturne-tiptap.bundle.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  sourcemap: false,
  minify: true,
  plugins: [{
    name: 'nocturne-history-kernel',
    setup(builder) {
      builder.onLoad({ filter: /prosemirror-history[\\/]dist[\\/]index\.js$/ }, async args => ({
        contents: (await readFile(args.path, 'utf8')) + historyExports,
        loader: 'js',
      }));
    },
  }],
});

console.log('Tiptap vendor bundle written to src/vendor/tiptap/nocturne-tiptap.bundle.js');
