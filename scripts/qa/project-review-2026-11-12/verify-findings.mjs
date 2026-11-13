import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/project-review-2026-11-12');
await mkdir(output, { recursive: true });
const root = 'scripts/qa/project-review-2026-11-12', results = [];
const observer = pathToFileURL(resolve('scripts/qa/observe-playwright.mjs')).href;
const execute = (file, directory) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', observer, join(root, file)], { env: { ...process.env, NOCTURNE_QA_DIR: join(output, directory), NOCTURNE_AUDIT_OUTPUT: join(output, directory) }, windowsHide: true, stdio: 'inherit' });
  child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error(`${file} exited ${code}`)));
});
const read = async (directory, file) => JSON.parse(await readFile(join(output, directory, file), 'utf8'));
const check = (id, description, passed, evidence) => {
  results.push({ name: `${id}: ${description}`, status: passed ? 'PASS' : 'FAIL', error: passed ? undefined : JSON.stringify(evidence), evidence });
  console.log(`${passed ? 'PASS' : 'FAIL'} ${id}: ${description}`);
};
try {
  await execute('probe-notes.mjs', 'notes');
  await execute('probe-data.mjs', 'data');
  await execute('probe-tutorial.mjs', 'tutorial');
  await execute('probe-motion.mjs', 'motion');
  const notes = new Map((await read('notes', 'note-observations.json')).map(item => [item.id, item.evidence]));
  const data = new Map((await read('data', 'observations.json')).map(item => [item.id, item.evidence]));
  const tutorial = new Map((await read('tutorial', 'observations.json')).map(item => [item.id, item.evidence]));
  let evidence = notes.get('note-form-reopen');
  check('B01', 'form edits survive reopening in the rich editor', evidence.body.trim() === evidence.editorText.trim(), evidence);
  evidence = notes.get('note-world-switch');
  check('B02', 'an open note remains saveable after a world switch', evidence.saved === true && evidence.storedBody.includes('НОВАЯ ФРАЗА'), evidence);
  evidence = data.get('two-tab-lore');
  check('B03', 'two tab edits retain both characters or preserve a conflict', evidence.names.includes('Альфа') && evidence.names.includes('Бета') || evidence.conflicts.length > 0, evidence);
  evidence = data.get('note-dump-immediate-edit');
  check('B04', 'a project copy contains the current rich note text', evidence.editor.trim() === evidence.exported.trim(), evidence);
  evidence = notes.get('note-search');
  check('B05', 'search stays available in a note document', evidence.panelActive && !!evidence.session, evidence);
  evidence = notes.get('note-replace');
  check('B06', 'replace finds the word in a note without throwing', evidence.matches > 0 && !notes.has('pageerror'), { ...evidence, pageerror: notes.get('pageerror') });
  evidence = notes.get('note-bookmark');
  check('B07', 'a note editor can create a bookmark', !!evidence.source && evidence.count > 0, evidence);
  evidence = notes.get('note-history');
  check('B08', 'a saved note version is accessible in history', evidence.snapshots > 0 && evidence.modal, evidence);
  evidence = notes.get('note-export');
  check('B09', 'the active note can use the common DOCX export', evidence.exported, evidence);
  evidence = notes.get('note-card-export');
  check('B09', 'the card DOCX export retains saved bold and italic marks', evidence.containsText && evidence.boldRun && evidence.italicRun, evidence);
  evidence = notes.get('note-ai-apply');
  check('B10', 'accepting a note suggestion changes its text', evidence.inserted && evidence.target && evidence.after !== evidence.before && !evidence.suggestionRemains, evidence);
  evidence = data.get('note-spellcheck');
  check('B11', 'an offered note spelling correction applies', !!evidence.match && evidence.applied === true && evidence.after.includes('здесь'), evidence);
  evidence = notes.get('sticky-note-controls');
  check('B12', 'manuscripts have no note exit control', !evidence.docIsNote && evidence.closeNoteButtons === 0, evidence);
  evidence = notes.get('note-delete-no-manuscripts');
  check('B13', 'deleting the sole note disposes its editor', !evidence.recordPresent && !evidence.editorPresent, evidence);
  evidence = tutorial.get('no-webgl-startup');
  check('B14', 'missing WebGL leaves a route to language choice or writing', evidence.startupReady || evidence.languageVisible || evidence.tutorialVisible, evidence);
  for (const size of ['320x740', '360x640']) {
    evidence = tutorial.get(`tutorial-layout-${size}`);
    check('B15', `tutorial controls fit the speech bubble at ${size}`, evidence.controls.every(control => !control.overflow && control.rect.left >= 0 && control.rect.right <= evidence.viewport.width), evidence);
  }
  results.push({ name: 'B16: pose silhouette quality', status: 'SKIP', reason: 'Visual confirmation: inspect tutorial/pose-blend-0.5.png; a frame mixture is intentional in the current shader and has no independent artistic oracle.' });
  for (const evidence of await read('motion', 'observations.json')) check('B17', `new tutorial controls transition at ${evidence.width}px`, evidence.animatedControlFrames > 0 || Number(evidence.firstBack?.backOpacity) < .99, evidence);
  evidence = data.get('note-live-draft');
  check('B18', 'live saving records a draft of the rich note', evidence.enabled && !!evidence.draft, evidence);
  evidence = data.get('entity-mentions-limit');
  check('B19', 'all entity mentions are reachable in the mentions dialog', evidence.matches === evidence.expected && evidence.displayed === evidence.expected, evidence);
} catch (error) {
  results.push({ name: 'Audit execution', status: 'FAIL', error: error.stack });
  console.error(error);
} finally {
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}
if (results.some(result => result.status === 'FAIL')) process.exitCode = 1;
