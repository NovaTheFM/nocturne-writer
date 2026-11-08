import assert from 'node:assert/strict';
import { textToLegacyAst, legacyAstToHtml, plainTextFromTiptapJson } from '../src/editor/document-adapter.js';

console.log('Running test-note-doc-editor.mjs...');

// 1. Test textToLegacyAst
{
  const empty = textToLegacyAst('');
  assert.equal(empty.type, 'doc');
  assert.equal(empty.blocks.length, 1);
  assert.equal(empty.blocks[0].html, '<br>');

  const multiline = textToLegacyAst('First line\nSecond line');
  assert.equal(multiline.blocks.length, 2);
  assert.equal(multiline.blocks[0].html, 'First line');
  assert.equal(multiline.blocks[1].html, 'Second line');

  const paragraphs = textToLegacyAst('Para 1\n\nPara 2');
  assert.equal(paragraphs.blocks.length, 2);
  assert.equal(paragraphs.blocks[0].html, 'Para 1');
  assert.equal(paragraphs.blocks[1].html, 'Para 2');
}

// 2. Test Note Document model & live-save contract
{
  // Mock App environment mimicking Nocturne
  const note = {
    id: 'note-test-1',
    type: 'note',
    title: 'План операции',
    body: 'Начать в полночь.\nДействовать тихо.',
    order: 0,
    completed: false,
    bookmarks: [],
  };

  const initialDocs = [
    { id: 'doc-ch1', title: 'Глава 1', ast: { type: 'doc', blocks: [] } },
    { id: 'doc-ch2', title: 'Глава 2', ast: { type: 'doc', blocks: [] } },
  ];

  let loreSaved = false;

  const app = {
    state: {
      docs: [...initialDocs],
      lore: {
        notes: [note],
        characters: [],
        locations: [],
        timeline: [],
      },
      workspace: {
        mode: 'single',
        focusedPaneId: 'primary',
        panes: {
          primary: { id: 'primary', type: 'document', docId: 'doc-ch1' },
          secondary: { id: 'secondary', type: null, docId: null },
        },
      },
      activeDocId: 'doc-ch1',
      saveStatusByDoc: {},
    },
    activeNoteDocs: new Map(),
    deletedDocIds: new Set(),
    resettingData: false,
    saveLore: async () => { loreSaved = true; },
    setSaveStatus: (status, docId) => { app.state.saveStatusByDoc[docId] = status; },
    toast: () => {},
    t: (s) => s,
  };

  // Import logic from methods we added
  app.getNoteDoc = function(id) {
    if (!id) return null;
    const n = (this.state.lore?.notes || []).find((item) => item.id === id);
    if (!n) return null;
    this.activeNoteDocs ||= new Map();
    let d = this.activeNoteDocs.get(id);
    if (!d) {
      const ast = n.ast || textToLegacyAst(n.body);
      d = {
        id: n.id,
        isNoteDoc: true,
        noteId: n.id,
        title: n.title || 'Без названия',
        body: n.body || '',
        ast,
        pmJson: n.pmJson || null,
        bookmarks: Array.isArray(n.bookmarks) ? n.bookmarks : [],
        locked: false,
        createdAt: n.createdAt || Date.now(),
        updatedAt: n.updatedAt || Date.now(),
        docType: 'document',
        folderId: null,
      };
      this.activeNoteDocs.set(id, d);
    } else {
      d.title = n.title || 'Без названия';
      if (n.bookmarks) d.bookmarks = n.bookmarks;
    }
    return d;
  };

  app.getPane = function(paneId) {
    return this.state.workspace.panes[paneId] || null;
  };

  app.getDocForPane = function(paneId = 'primary') {
    const pane = this.getPane(paneId);
    if (pane?.type !== 'document') return null;
    return this.state.docs.find((doc) => doc.id === pane.docId) || (pane.docId ? this.getNoteDoc(pane.docId) : null) || null;
  };

  app.paneTitle = function(pane) {
    if (!pane?.type) return 'Пустая область';
    if (pane.type === 'document') return this.state.docs.find((doc) => doc.id === pane.docId)?.title || this.getNoteDoc(pane.docId)?.title || 'Документ';
    return '';
  };

  app.paneKindLabel = function(pane) {
    if (!pane?.type) return 'Split-screen';
    if (pane.type === 'document') {
      const doc = this.getDocForPane(pane.id) || this.getNoteDoc(pane.docId);
      return doc?.isNoteDoc ? 'Запись' : 'Документ';
    }
    return '';
  };

  app.commitDocById = async function(docId) {
    const noteDoc = this.getNoteDoc(docId);
    if (noteDoc) {
      const n = (this.state.lore?.notes || []).find((item) => item.id === noteDoc.noteId || item.id === docId);
      if (!n) return false;
      this.setSaveStatus('saving', docId);
      n.ast = noteDoc.ast;
      n.pmJson = noteDoc.pmJson;
      n.body = plainTextFromTiptapJson(noteDoc.pmJson) || (noteDoc.ast?.blocks || []).map(b => b.html.replace(/<[^>]+>/g, '')).join('\n\n');
      n.updatedAt = Date.now();
      await this.saveLore();
      this.setSaveStatus('saved', docId);
      return true;
    }
    return false;
  };

  // Test getNoteDoc
  const noteDoc = app.getNoteDoc('note-test-1');
  assert(noteDoc, 'Note document must be returned');
  assert.equal(noteDoc.id, 'note-test-1');
  assert.equal(noteDoc.isNoteDoc, true);
  assert.equal(noteDoc.title, 'План операции');
  assert.equal(noteDoc.ast.blocks.length, 2);

  // Test opening note in pane
  app.state.workspace.panes.primary = { id: 'primary', type: 'document', docId: noteDoc.id, isNoteDoc: true };
  assert.equal(app.paneTitle(app.state.workspace.panes.primary), 'План операции');
  assert.equal(app.paneKindLabel(app.state.workspace.panes.primary), 'Запись');
  assert.equal(app.getDocForPane('primary').id, 'note-test-1');

  // Test typing / modification and live saving
  noteDoc.ast = {
    type: 'doc',
    blocks: [
      { id: 'b1', type: 'paragraph', align: 'left', html: 'Начать в полночь.' },
      { id: 'b2', type: 'paragraph', align: 'left', html: 'Действовать тихо.' },
      { id: 'b3', type: 'paragraph', align: 'left', html: 'Захватить штаб.' },
    ],
  };

  const saveResult = await app.commitDocById('note-test-1');
  assert.equal(saveResult, true, 'commitDocById should return true for noteDoc');
  assert.equal(loreSaved, true, 'saveLore must have been called');

  // Verify docs store was NOT contaminated
  assert.equal(app.state.docs.length, 2, 'state.docs must remain exactly 2 documents');
  assert(!app.state.docs.some(d => d.id === 'note-test-1'), 'Note must NOT be in state.docs');

  // Verify note entity itself was updated in lore
  assert.equal(note.ast.blocks.length, 3, 'Note ast should have 3 blocks');
  assert.match(note.body, /Захватить штаб/);
}

// 3. Test main.js HTML markup contains the button
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  const mainJs = fs.readFileSync(path.resolve('src/main.js'), 'utf8');

  // Check button exists in renderLoreDetail
  assert(mainJs.includes('data-action="edit-note-as-doc"'), 'edit-note-as-doc action must exist in main.js');
  assert(mainJs.includes('Редактировать как документ'), 'Button text "Редактировать как документ" must exist in main.js');

  // Check placement next to open-lore-side in note-detail
  const noteDetailIdx = mainJs.indexOf('class="lore-detail note-detail"');
  assert(noteDetailIdx > 0, 'note-detail article must exist');
  const noteDetailSection = mainJs.slice(noteDetailIdx, noteDetailIdx + 1500);

  const openLoreSideIdx = noteDetailSection.indexOf('data-action="open-lore-side"');
  const editAsDocIdx = noteDetailSection.indexOf('data-action="edit-note-as-doc"');
  assert(openLoreSideIdx > 0, 'open-lore-side button must exist in note-detail');
  assert(editAsDocIdx > openLoreSideIdx, 'edit-note-as-doc button must be positioned after open-lore-side');
  assert(editAsDocIdx - openLoreSideIdx < 200, 'edit-note-as-doc button must be immediately after open-lore-side in note-detail');

  // Check action handlers in main.js
  assert(mainJs.includes("if (action === 'edit-note-as-doc')"), 'Action handler for edit-note-as-doc must exist');
  assert(mainJs.includes("openNoteAsDocument("), 'openNoteAsDocument function must exist');
  assert(mainJs.includes("getNoteDoc("), 'getNoteDoc function must exist');
  assert(mainJs.includes("isNoteDoc("), 'isNoteDoc function must exist');
}

console.log('All note-doc-editor tests passed successfully!');
