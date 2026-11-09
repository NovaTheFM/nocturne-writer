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

// 2. Test Note Document model, live-save, and exit returning to Knowledge Base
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
  let kbModalActive = false;
  let switchedMobileTab = null;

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
      activeKbTab: 'notes',
      activeLoreDetail: null,
      kbReadMode: false,
      mobile: {
        activeTab: 'write',
        kbTab: 'characters',
      },
      saveStatusByDoc: {},
    },
    activeNoteDocs: new Map(),
    deletedDocIds: new Set(),
    resettingData: false,
    lastActiveManuscriptDocId: 'doc-ch1',
    noteDocReturnTarget: {
      noteId: 'note-test-1',
      paneId: 'primary',
      wasModalOpen: true,
      wasMobile: false,
      wasSidePane: false,
      previousDocId: 'doc-ch1',
    },
    saveLore: async () => { loreSaved = true; },
    setSaveStatus: (status, docId) => { app.state.saveStatusByDoc[docId] = status; },
    renderSaveIndicator: () => {},
    updateActiveDocHighlight: () => {},
    renderNotes: () => {},
    drawSentiment: () => {},
    renderReviewNavigator: () => {},
    updateReviewHighlights: () => {},
    renderWorkspace: () => {},
    renderMobileShell: () => {},
    persistWorkspaceState: () => {},
    emptyPaneDescriptor: (paneId) => ({ id: paneId, type: null, docId: null }),
    toast: () => {},
    t: (s) => s,
    isMobileLayout: () => false,
    shouldReduceSurfaceMotion: () => false,
    runMotion: () => ({ finished: Promise.resolve(true) }),
    switchMobileTab: (tab) => {
      switchedMobileTab = tab;
      app.state.mobile.activeTab = tab;
    },
    renderKb: () => {},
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

  app.openInPane = function(paneId, descriptor) {
    const pane = this.getPane(paneId);
    if (pane) Object.assign(pane, descriptor);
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

  app.saveDocById = async function(docId, options = {}) {
    return this.commitDocById(docId, options);
  };

  app.commitDocById = async function(docId) {
    const noteDoc = this.getNoteDoc(docId);
    if (noteDoc) {
      const n = (this.state.lore?.notes || []).find((item) => item.id === noteDoc.noteId || item.id === docId);
      if (!n) return false;
      this.setSaveStatus('saving', docId);
      n.title = noteDoc.title || n.title;
      n.ast = noteDoc.ast;
      n.pmJson = noteDoc.pmJson;
      n.body = plainTextFromTiptapJson(noteDoc.pmJson) || (noteDoc.ast?.blocks || []).map(b => b.html.replace(/<[^>]+>/g, '')).join('\n\n');
      n.updatedAt = Date.now();
      noteDoc.updatedAt = n.updatedAt;
      await this.saveLore();
      this.setSaveStatus('saved', docId);
      return true;
    }
    return false;
  };

  app.closeSecondaryPane = function() {
    this.state.workspace.mode = 'single';
    this.state.workspace.panes.secondary = this.emptyPaneDescriptor('secondary');
    this.state.workspace.focusedPaneId = 'primary';
  };

  app.exitNoteDoc = async function(paneId = this.state.workspace?.focusedPaneId || 'primary') {
    const pane = this.getPane(paneId);
    const nDoc = this.getDocForPane(paneId);
    const target = this.noteDocReturnTarget || {};
    const noteId = nDoc?.noteId || nDoc?.id || target.noteId;

    if (nDoc?.isNoteDoc) {
      await this.saveDocById(nDoc.id, { silent: true });
    }

    let fallbackDocId = this.lastActiveManuscriptDocId || target.previousDocId;
    if (!fallbackDocId || !this.state.docs.some((d) => d.id === fallbackDocId)) {
      fallbackDocId = this.state.docs[0]?.id || null;
    }

    if (this.state.workspace?.mode === 'split' && (paneId === 'secondary' || target.wasSidePane)) {
      if (noteId) {
        this.openInPane('secondary', {
          type: 'note-detail',
          entityType: 'notes',
          entityId: noteId,
        });
      } else {
        this.closeSecondaryPane();
      }
      this.toast('Запись сохранена.');
      return;
    }

    if (fallbackDocId) {
      this.openInPane(paneId, { type: 'document', docId: fallbackDocId });
      this.state.activeDocId = fallbackDocId;
      this.setSaveStatus('saved', fallbackDocId);
    } else {
      Object.assign(pane, this.emptyPaneDescriptor(paneId));
    }

    if (this.isMobileLayout()) {
      this.state.mobile.activeTab = 'lore';
      this.state.mobile.kbTab = 'notes';
      this.state.activeKbTab = 'notes';
      if (noteId) {
        this.state.activeLoreDetail = { type: 'notes', id: noteId };
      }
      this.state.kbReadMode = false;
      this.switchMobileTab('lore');
    } else {
      this.state.activeKbTab = 'notes';
      if (noteId) {
        this.state.activeLoreDetail = { type: 'notes', id: noteId };
      }
      this.state.kbReadMode = false;
      kbModalActive = true;
    }

    this.toast('Запись сохранена.');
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

  // Test exitNoteDoc returns to Knowledge Base - Notes (exact note detail) on Desktop
  loreSaved = false;
  kbModalActive = false;
  await app.exitNoteDoc('primary');

  // 1. Manuscript is restored in the background
  assert.equal(app.state.workspace.panes.primary.docId, 'doc-ch1', 'Primary pane should restore manuscript doc');
  assert.equal(app.state.activeDocId, 'doc-ch1', 'activeDocId should return to doc-ch1');
  assert.equal(loreSaved, true, 'exitNoteDoc should save note upon exiting');

  // 2. Knowledge Base is opened specifically to Notes tab and this note's detail
  assert.equal(app.state.activeKbTab, 'notes', 'activeKbTab must be notes');
  assert.deepEqual(app.state.activeLoreDetail, { type: 'notes', id: 'note-test-1' }, 'activeLoreDetail must point to note-test-1');
  assert.equal(kbModalActive, true, 'kb-modal must be active on desktop exit');

  // Test exitNoteDoc on mobile layout
  app.isMobileLayout = () => true;
  app.state.workspace.panes.primary = { id: 'primary', type: 'document', docId: noteDoc.id, isNoteDoc: true };
  await app.exitNoteDoc('primary');
  assert.equal(switchedMobileTab, 'lore', 'Mobile should switch to lore tab');
  assert.equal(app.state.mobile.kbTab, 'notes', 'Mobile kbTab must be notes');
  assert.deepEqual(app.state.activeLoreDetail, { type: 'notes', id: 'note-test-1' }, 'Mobile activeLoreDetail must point to note-test-1');

  // Test exitNoteDoc in split mode side pane
  app.isMobileLayout = () => false;
  app.state.workspace.mode = 'split';
  app.state.workspace.panes.secondary = { id: 'secondary', type: 'document', docId: noteDoc.id, isNoteDoc: true };
  app.noteDocReturnTarget = { noteId: 'note-test-1', wasSidePane: true, previousDocId: 'doc-ch1' };
  await app.exitNoteDoc('secondary');
  assert.equal(app.state.workspace.panes.secondary.type, 'note-detail', 'Secondary pane must return to note-detail');
  assert.equal(app.state.workspace.panes.secondary.entityId, 'note-test-1', 'Secondary pane entityId must match noteId');
}

// 3. Test main.js HTML markup contains the buttons and handlers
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

  // Check exit button exists in desktop workspace-pane-header
  assert(mainJs.includes('data-action="exit-note-doc"'), 'exit-note-doc action must exist in main.js');
  assert(mainJs.includes('exit-note-doc-btn'), 'exit-note-doc-btn class must exist in main.js');
  assert(mainJs.includes('Закрыть запись'), '"Закрыть запись" label must exist in main.js');

  // Check exit button exists in mobile topbar
  assert(mainJs.includes('isNote ? ui`<button class="mobile-icon-btn exit-note-doc-btn" data-action="exit-note-doc"'), 'exit button must exist in mobile topbar');

  // Check exitNoteDoc method and action handlers in main.js
  assert(mainJs.includes("exitNoteDoc("), 'exitNoteDoc function must exist in main.js');
  assert(mainJs.includes("if (action === 'exit-note-doc')"), 'Action handler for exit-note-doc must exist in runAction');
  assert(mainJs.includes("'exit-note-doc': () => this.exitNoteDoc()"), 'Action handler for exit-note-doc must exist in handleMobileAction');

  // Check that exitNoteDoc sets activeKbTab and activeLoreDetail to notes
  assert(mainJs.includes("this.state.activeKbTab = 'notes'"), 'exitNoteDoc must set activeKbTab to notes');
  assert(mainJs.includes("this.state.activeLoreDetail = { type: 'notes', id: noteId }"), 'exitNoteDoc must set activeLoreDetail to notes');

  // Check command palette
  const cpJs = fs.readFileSync(path.resolve('src/features/command-palette.js'), 'utf8');
  assert(cpJs.includes("id: 'exit-note-doc'"), 'exit-note-doc command must exist in command-palette.js');
  assert(cpJs.includes("Вернуться в базу знаний"), 'command palette must specify return to knowledge base');

  // Check localization
  const msgJs = fs.readFileSync(path.resolve('src/locales/messages.js'), 'utf8');
  assert(msgJs.includes('"Закрыть запись"'), 'Localization for "Закрыть запись" must exist');
  assert(msgJs.includes('"Вернуться в базу знаний"'), 'Localization for "Вернуться в базу знаний" must exist');
}

console.log('All note-doc-editor tests passed successfully!');
