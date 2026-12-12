import { msg } from '../core/i18n.js';
import { BookmarkExtension, BookmarkStep, bookmarkPluginKey } from './bookmark-plugin.js';
import { normalizeBookmarks, editorIndex } from '../features/bookmark-model.js';
import { Editor, Extension, StarterKit, TextAlign, Underline, Placeholder, Plugin, PluginKey, Decoration, DecorationSet, HorizontalRule, TextSelection } from '../vendor/tiptap/nocturne-tiptap.bundle.js';
import { ensureTiptapBlockIds, legacyAstToHtml, projectWritingDocument, tiptapJsonToLegacyAst } from './document-adapter.js';
import { beginVisualResize, calculateVisualPages, disposeVisualPagination, paintInitialPaper, scheduleVisibleWraps, updateActivePageHighlight } from './visual-pagination.js';
import { NocturneWriterAnalysis, writerAnalysisKey } from './writer-analysis.js';
import { paginationPluginKey } from './pagination-state.js';
import { writingLayout, writingSmartInput } from './rust-writing-engine.js';
import { canvasManuscriptAvailable, refreshCanvasManuscript, resumeCanvasManuscript, suspendCanvasManuscript, syncCanvasTextOverlays } from './canvas-manuscript.js';
import { bindManuscriptWheel } from './manuscript-scroll.js';
import { revealViewportSelection, viewportPaginationActive } from './viewport-pagination.js';
import { normalizeTypoToken } from '../core/typos.js';
import { uid, buildSummary, buildSummaryFromText } from '../core/utils.js';

export { paginationPluginKey };
export const activeBlockPluginKey = new PluginKey('nocturneActiveBlock');

const NocturneActiveBlock = Extension.create({
  name: 'nocturneActiveBlock',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: activeBlockPluginKey,
        props: {
          decorations(state) {
            const { $from } = state.selection;
            if (!$from || $from.depth < 1) return DecorationSet.empty;
            try {
              const start = $from.before(1);
              const end = $from.after(1);
              const dec = Decoration.node(start, end, { class: 'active-block' });
              return DecorationSet.create(state.doc, [dec]);
            } catch (e) {
              return DecorationSet.empty;
            }
          },
        },
      }),
    ];
  },
});

const NocturnePagination = Extension.create({
  name: 'nocturnePagination',
  addProseMirrorPlugins() {
    const bridge = this.options.bridge;
    return [
      new Plugin({
        key: paginationPluginKey,
        state: {
          init() {
            return {
              decorations: DecorationSet.empty,
              pageBreaks: [],
            };
          },
          apply(tr, value) {
            const meta = tr.getMeta(paginationPluginKey);
            if (meta) {
              return meta;
            }
            const mappedBreaks = value.pageBreaks.map(brk => {
              try {
                return { ...brk, pos: tr.mapping.map(brk.pos) };
              } catch (e) {
                return brk;
              }
            });
            const decorations = tr.docChanged && value.rustWrapped
              ? value.decorations.remove(value.decorations.find(undefined, undefined, spec => spec.rustWrap))
              : value.decorations;
            return {
              ...value,
              decorations: decorations.map(tr.mapping, tr.doc),
              rustWrapped: value.rustWrapped && !tr.docChanged,
              pageBreaks: mappedBreaks,
              viewport: value.viewport ? { from: tr.mapping.map(value.viewport.from), to: tr.mapping.map(value.viewport.to) } : null,
            };
          },
        },
        props: {
          handleScrollToSelection(view) {
            if (!viewportPaginationActive(view)) return false;
            const paneId = view.dom.getAttribute('data-pane-id'), instance = bridge.instances.get(paneId);
            if (instance && revealViewportSelection(view, instance.pageShell)) bridge.flushVisualPages(paneId);
            return true;
          },
          decorations(state) {
            const paginationState = paginationPluginKey.getState(state);
            return paginationState.decorations;
          },
        },
        view(editorView) {
          const scroll = editorView.dom.closest('.editor-scroll-area');
          const onScroll = () => scheduleVisibleWraps(editorView);
          scroll?.addEventListener('scroll', onScroll, { passive: true });
          return {
            update(view, prevState) {
              if (view.state.selection !== prevState.selection) {
                const paneId = view.dom.getAttribute('data-pane-id'), instance = bridge.instances.get(paneId);
                if (instance && revealViewportSelection(view, instance.pageShell)) bridge.flushVisualPages(paneId);
              }
              if (view.state.doc !== prevState.doc) bridge.scheduleVisualPages(view.dom.getAttribute('data-pane-id'));
            },
            destroy() { scroll?.removeEventListener('scroll', onScroll); },
          };
        },
      }),
    ];
  },
});

const BlockIdentity = Extension.create({
  name: 'nocturneBlockIdentity',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading', 'blockquote'],
        attributes: {
          blockId: {
            default: null,
            parseHTML: (element) => element.getAttribute('data-block-id'),
            renderHTML: (attributes) => attributes.blockId ? { 'data-block-id': attributes.blockId } : {},
          },
        },
      },
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('nocturneBlockIdentity'),
        appendTransaction(transactions, oldState, newState) {
          if (!transactions.some(tr => tr.docChanged)) {
            return;
          }
          if (oldState.doc.childCount === newState.doc.childCount && !transactions.some(tr => tr.steps.some(s => s.toJSON?.()?.stepType === 'replace' && (s.from !== s.to || s.slice?.content?.length > 1)))) {
            return;
          }
          let tr = newState.tr;
          let modified = false;
          const seenIds = new Set();
          newState.doc.descendants((node, pos) => {
            if (['paragraph', 'heading', 'blockquote'].includes(node.type.name)) {
              const id = node.attrs.blockId;
              if (!id || seenIds.has(id)) {
                const newId = uid('block');
                tr = tr.setNodeMarkup(pos, undefined, {
                  ...node.attrs,
                  blockId: newId,
                });
                modified = true;
                seenIds.add(newId);
              } else {
                seenIds.add(id);
              }
            }
          });
          if (modified) {
            return tr;
          }
        },
      }),
    ];
  },
});

function isEntityBoundary(char) {
  return !char || !/[\p{L}\p{M}\p{N}_'’‐‑-]/u.test(char);
}

function buildEntityLookupMap(index) {
  const map = new Map();
  if (!index || !index.length) return map;
  for (let i = 0; i < index.length; i++) {
    const item = index[i];
    const firstChar = item.normalized ? item.normalized[0] : '';
    if (firstChar) {
      if (!map.has(firstChar)) map.set(firstChar, []);
      map.get(firstChar).push(item);
    }
  }
  return map;
}

function findEntityMatches(text, index, lookupMap = null) {
  if (!text || !index || !index.length) return [];
  const normalizedText = normalizeTypoToken(text);
  const matches = [];
  const map = lookupMap || buildEntityLookupMap(index);
  const len = text.length;
  let pos = 0;

  while (pos < len) {
    if (!isEntityBoundary(text[pos - 1])) {
      while (pos < len && !isEntityBoundary(text[pos])) {
        pos++;
      }
      pos++;
      continue;
    }

    const firstChar = normalizedText[pos];
    const candidates = map.get(firstChar);
    let matched = null;

    if (candidates && candidates.length > 0) {
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const mLen = candidate.mention.length;
        if (pos + mLen <= len &&
            normalizedText.startsWith(candidate.normalized, pos) &&
            isEntityBoundary(text[pos + mLen])) {
          matched = candidate;
          break;
        }
      }
    }

    if (matched) {
      matches.push({ ...matched, start: pos, end: pos + matched.mention.length });
      pos += matched.mention.length;
    } else {
      pos += 1;
    }
  }
  return matches;
}

const NocturneEntityMentions = Extension.create({
  name: 'nocturneEntityMentions',
  addOptions() {
    return {
      getMentionIndex: () => [],
    };
  },
  addProseMirrorPlugins() {
    const extension = this;
    const key = new PluginKey('nocturneEntityMentions');
    let cachedMentionIndex = null;
    let cachedLookupMap = null;

    const getIndexAndMap = () => {
      const index = extension.options.getMentionIndex() || [];
      if (index !== cachedMentionIndex) {
        cachedMentionIndex = index;
        cachedLookupMap = buildEntityLookupMap(index);
      }
      return { index: cachedMentionIndex, lookupMap: cachedLookupMap };
    };

    const scanNodeForDecos = (doc, fromPos, toPos, index, lookupMap) => {
      const decos = [];
      doc.nodesBetween(fromPos, toPos, (node, pos) => {
        if (node.isText) {
          const text = node.text || '';
          const matches = findEntityMatches(text, index, lookupMap);
          matches.forEach((match) => {
            const from = pos + match.start;
            const to = pos + match.end;

            const attrs = {
              class: match.type === 'family-group' ? 'entity-link entity-family-link' : 'entity-link',
              tabindex: '0',
            };

            if (match.type === 'family-group') {
              attrs['data-entity-kind'] = 'family';
              attrs['data-family-name'] = match.familyName;
              attrs['data-entity-label'] = `Семья ${match.familyName}`;
              attrs['aria-label'] = msg`Семья ${match.familyName}`;
            } else {
              attrs['data-entity-kind'] = match.kind;
              attrs['data-entity-id'] = match.entity.id;
              attrs['data-entity-label'] = match.entity.displayName || match.entity.name;
              attrs['aria-label'] = match.entity.displayName || match.entity.name;
            }

            decos.push(Decoration.inline(from, to, attrs));
          });
        }
      });
      return decos;
    };

    const buildFullDecos = (doc) => {
      const { index, lookupMap } = getIndexAndMap();
      if (!index || !index.length) return DecorationSet.empty;
      const decos = scanNodeForDecos(doc, 0, doc.content.size, index, lookupMap);
      return DecorationSet.create(doc, decos);
    };

    return [
      new Plugin({
        key,
        state: {
          init(config, instance) {
            return buildFullDecos(instance.doc);
          },
          apply(tr, value, oldState, newState) {
            const forced = tr.getMeta('nocturneEntityMentionsForceUpdate');
            if (forced) {
              return buildFullDecos(newState.doc);
            }
            if (!tr.docChanged) {
              return value;
            }

            const { index, lookupMap } = getIndexAndMap();
            if (!index || !index.length) {
              return DecorationSet.empty;
            }

            let decos = value.map(tr.mapping, newState.doc);

            tr.steps.forEach(step => {
              step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
                const docSize = newState.doc.content.size;
                if (docSize <= 0) return;
                const safeStart = Math.max(0, Math.min(newStart, docSize));
                const safeEnd = Math.max(0, Math.min(newEnd, docSize));
                const $from = newState.doc.resolve(safeStart);
                const $to = newState.doc.resolve(safeEnd);
                const blockStart = $from.start($from.depth);
                const blockEnd = $to.end($to.depth);

                decos = decos.remove(decos.find(blockStart, blockEnd));

                const newBlockDecos = scanNodeForDecos(newState.doc, blockStart, blockEnd, index, lookupMap);
                if (newBlockDecos.length > 0) {
                  decos = decos.add(newState.doc, newBlockDecos);
                }
              });
            });

            return decos;
          },
        },
        props: {
          decorations(state) {
            return key.getState(state);
          },
        },
      }),
    ];
  },
});

function bridgeFindBestQuoteOffset(text, quote, prefix = '', suffix = '', oldOffset = 0) {
  if (!quote) return -1;
  const matches = [];
  let index = text.indexOf(quote);
  while (index >= 0) {
    let score = 0;
    const before = text.slice(Math.max(0, index - String(prefix).length), index);
    const after = text.slice(index + quote.length, index + quote.length + String(suffix).length);
    if (prefix && before.endsWith(prefix)) score += prefix.length;
    if (suffix && after.startsWith(suffix)) score += suffix.length;
    matches.push({ index, score, distance: Math.abs(index - Number(oldOffset || 0)) });
    index = text.indexOf(quote, index + Math.max(1, quote.length));
  }
  if (!matches.length) return -1;
  matches.sort((a, b) => b.score - a.score || a.distance - b.distance);
  if (matches.length > 1 && matches[0].score === matches[1].score && matches[0].score === 0) return -1;
  return matches[0].index;
}

const NocturneAutoformat = Extension.create({
  name: 'nocturneAutoformat',
  addOptions() {
    return {
      getSettings: () => ({}),
    };
  },
  addProseMirrorPlugins() {
    const extension = this;
    let lastDoubleDashReplacement = null;

    return [
      new Plugin({
        key: new PluginKey('nocturneAutoformat'),
        props: {
          handleTextInput(view, from, to, text) {
            const settings = extension.options.getSettings() || {};
            const state = view.state;
            const $from = state.selection.$from;
            if ($from.depth === 0 || view.composing || from !== to || $from.parent.type.name === 'codeBlock' || state.storedMarks?.some(mark => mark.type.name === 'code') || $from.marks().some(mark => mark.type.name === 'code')) return false;
            const parent = $from.parent;
            const textBefore = parent.textBetween(0, $from.parentOffset, null, '\0');
            const action = writingSmartInput(text, textBefore, settings);
            const legacy = action === undefined;

            if (action === 1 || (legacy && (settings.autoReplaceDoubleDash || settings.smartPunctuation) && text === '-' && textBefore.endsWith('-'))) {
              const start = $from.pos - 1;
              const tr = state.tr.insertText('—', start, $from.pos);
              view.dispatch(tr);
              const newPos = view.state.selection.from;
              lastDoubleDashReplacement = {
                pos: newPos,
                timestamp: Date.now()
              };
              return true; // handled
            }

            if (action === 2 || (legacy && settings.smartPunctuation && text === '.' && textBefore.endsWith('..'))) {
              view.dispatch(state.tr.insertText('…', from - 2, to));
              return true;
            }
            if (action === 3 || action === 4 || (legacy && settings.smartPunctuation && text === '"')) {
              const opening = legacy ? !textBefore || /[\s([{—–-]$/u.test(textBefore) : action === 3;
              view.dispatch(state.tr.insertText(opening ? '«' : '»', from, to));
              return true;
            }

            if (action === 5 || (legacy && settings.autoReplaceEnDash && text === ' ' && textBefore.endsWith(' -'))) {
              const start = $from.pos - 1; // position of '-'
              const tr = state.tr.insertText('–', start, $from.pos);
              view.dispatch(tr);
              return false; // let Prosemirror insert the typed space after '–'
            }

            return false;
          },
          handleKeyDown(view, event) {
            if (event.key === 'Backspace') {
              const state = view.state;
              const { selection } = state;
              if (selection.empty && lastDoubleDashReplacement) {
                const pos = selection.from;
                const timeDiff = Date.now() - lastDoubleDashReplacement.timestamp;
                if (pos === lastDoubleDashReplacement.pos && timeDiff < 10000) {
                  const $from = selection.$from;
                  const textBefore = $from.parent.textBetween(0, $from.parentOffset, null, '\0');
                  if (textBefore.endsWith('—')) {
                    event.preventDefault();
                    const tr = state.tr.insertText('--', pos - 1, pos);
                    view.dispatch(tr);
                    lastDoubleDashReplacement = null;
                    return true;
                  }
                }
              }
              lastDoubleDashReplacement = null;
            }
            return false;
          }
        }
      })
    ];
  }
});

const NocturneInputRules = Extension.create({
  name: 'nocturneInputRules',
  addOptions() {
    return {
      getRules: () => [],
    };
  },
  addProseMirrorPlugins() {
    const extension = this;
    return [
      new Plugin({
        key: new PluginKey('nocturneInputRules'),
        props: {
          handleTextInput(view, from, to, text) {
            if (text !== ' ') return false;
            const state = view.state;
            const $from = state.selection.$from;
            if ($from.depth === 0) return false;
            const parent = $from.parent;
            const textBefore = parent.textBetween(0, $from.parentOffset, null, '\0');
            const rules = extension.options.getRules() || [];
            for (const rule of rules) {
              if (!rule.enabled || !rule.trigger) continue;
              if (textBefore === rule.trigger) {
                const start = $from.pos - rule.trigger.length;
                return executeRuleAction(view, rule, start, $from.pos, false);
              }
            }
            return false;
          },
          handleKeyDown(view, event) {
            if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
            const state = view.state;
            const $from = state.selection.$from;
            if ($from.depth === 0) return false;
            const parent = $from.parent;
            const textBefore = parent.textBetween(0, $from.parentOffset, null, '\0');
            const rules = extension.options.getRules() || [];
            for (const rule of rules) {
              if (!rule.enabled || !rule.trigger) continue;
              if (textBefore === rule.trigger) {
                const start = $from.pos - rule.trigger.length;
                return executeRuleAction(view, rule, start, $from.pos, true);
              }
            }
            return false;
          }
        }
      })
    ];
  }
});

function executeRuleAction(view, rule, from, to, isEnter = false) {
  const { state, dispatch } = view;
  const tr = state.tr;
  
  if (rule.action === 'center' || rule.action === 'align-right') {
    const $pos = tr.doc.resolve(from);
    const depth = $pos.depth;
    if (depth > 0) {
      const node = $pos.node(depth);
      if (node && (node.type.name === 'paragraph' || node.type.name === 'heading')) {
        tr.setNodeMarkup($pos.before(depth), null, {
          ...node.attrs,
          textAlign: rule.action === 'center' ? 'center' : 'right'
        });
        
        if (isEnter) {
          const blockEnd = $pos.after(depth);
          const pType = state.schema.nodes.paragraph;
          const nextParagraph = pType.create();
          tr.insert(blockEnd, nextParagraph);
          const targetPos = Math.min(blockEnd + 1, tr.doc.content.size - 1);
          tr.setSelection(TextSelection.create(tr.doc, targetPos));
        }
      }
    }
    dispatch(tr);
    return true;
  }
  
  // For other actions (headings, separators), delete the trigger first
  tr.delete(from, to);
  
  if (rule.action === 'heading-2' || rule.action === 'heading-3') {
    const type = state.schema.nodes.heading;
    if (type) {
      const level = rule.action === 'heading-2' ? 2 : 3;
      const $pos = tr.doc.resolve(from);
      const depth = $pos.depth;
      if (depth > 0) {
        const node = $pos.node(depth);
        tr.setNodeMarkup($pos.before(depth), type, {
          ...node.attrs,
          level
        });
      }
    }
    dispatch(tr);
    return true;
  }
  
  if (rule.action === 'separator') {
    const type = state.schema.nodes.horizontalRule;
    if (type) {
      const $pos = tr.doc.resolve(from);
      const depth = $pos.depth;
      if (depth > 0) {
        const blockStart = $pos.before(depth);
        const blockEnd = $pos.after(depth);
        const pmNode = type.create();
        const pType = state.schema.nodes.paragraph;
        const nextParagraph = pType.create();
        tr.replaceWith(blockStart, blockEnd, [pmNode, nextParagraph]);
        const targetPos = Math.min(blockStart + pmNode.nodeSize + 1, tr.doc.content.size - 1);
        tr.setSelection(TextSelection.create(tr.doc, targetPos));
      }
    }
    dispatch(tr);
    return true;
  }
  
  if (rule.action === 'custom-text') {
    const $pos = tr.doc.resolve(from);
    const depth = $pos.depth;
    if (depth > 0) {
      const blockStart = $pos.before(depth);
      const blockEnd = $pos.after(depth);
      const pType = state.schema.nodes.paragraph;
      const separatorParagraph = pType.create(
        { textAlign: 'center' },
        rule.customText ? state.schema.text(rule.customText) : []
      );
      const nextParagraph = pType.create();
      tr.replaceWith(blockStart, blockEnd, [separatorParagraph, nextParagraph]);
      const targetPos = Math.min(blockStart + separatorParagraph.nodeSize + 1, tr.doc.content.size - 1);
      tr.setSelection(TextSelection.create(tr.doc, targetPos));
    }
    dispatch(tr);
    return true;
  }
  
  return false;
}

export class NocturneEditorBridge {
  constructor({ onChange, onFocus, onSelectionUpdate, onVisualPagesCalculated, getSettings, getDoc, getMentionIndex, onKeydown, getActiveBookmarkId, motion, bookmarkController }) {
    this.instances = new Map();
    this.onChange = onChange;
    this.onFocus = onFocus;
    this.onSelectionUpdate = onSelectionUpdate;
    this.onVisualPagesCalculated = onVisualPagesCalculated;
    this.getSettings = getSettings;
    this.getDoc = getDoc;
    this.getMentionIndex = getMentionIndex;
    this.onKeydown = onKeydown;
    this.getActiveBookmarkId = getActiveBookmarkId;
    this.visualPageRaf = new Map();
    this.motion = motion;
    this.bookmarkController = bookmarkController;
  }

  mount({ paneId, doc, host, pageShell, overlay, readOnly = false }) {
    if (!paneId || !doc || !host) return null;
    this.destroy(paneId);
    if (doc.pmJson) {
      doc.pmJson = ensureTiptapBlockIds(doc.pmJson);
    }

    // ProseMirror handles keyboard scrolling itself, bypassing CSS scroll-padding.
    const topInset = () => {
      const scroll = host.closest('.editor-scroll-area');
      return scroll ? parseFloat(getComputedStyle(scroll).scrollPaddingTop) || 0 : 0;
    };
    const editor = new Editor({
      element: host,
      editable: !readOnly,
      content: doc.pmJson || legacyAstToHtml(doc.ast),
      extensions: [
        NocturneAutoformat.configure({
          getSettings: () => this.getSettings?.() || {}
        }),
        NocturneInputRules.configure({
          getRules: () => {
            const settings = this.getSettings?.() || {};
            return settings.customInputRules || [];
          }
        }),
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
          history: { depth: 100 },
          horizontalRule: false,
          bulletList: false,
          orderedList: false,
          underline: false,
        }),
        HorizontalRule.extend({
          addInputRules() {
            return [];
          }
        }),
        Underline,
        TextAlign.configure({ types: ['heading', 'paragraph'] }),
        Placeholder.configure({ placeholder: '' }),
        NocturneActiveBlock,
        NocturneWriterAnalysis.configure({ getSettings: () => this.getSettings?.() || {} }),
        BlockIdentity,
        NocturnePagination.configure({ bridge: this }),
        NocturneEntityMentions.configure({
          getMentionIndex: () => this.getMentionIndex?.() || [],
        }),
        BookmarkExtension.configure({
          getBookmarks: () => this.getDoc?.(doc.id)?.bookmarks || [],
          getSettings: () => this.getSettings?.() || {},
          onChange: values => this.bookmarkController?.editorValues(paneId, doc, values),
          confirmDeletion: values => this.bookmarkController?.confirmTextDeletion(values) ?? true,
          draw: view => this.bookmarkController?.drawEditor(paneId, view),
          clear: () => this.bookmarkController?.clearEditor({ dom: host.querySelector('.ProseMirror') }),
        }),
      ],
      editorProps: {
        scrollThreshold: { get top() { return topInset(); }, bottom: 0, left: 0, right: 0 },
        scrollMargin: { get top() { return topInset() + 5; }, bottom: 5, left: 5, right: 5 },
        attributes: {
          class: 'page-content-prosemirror',
          spellcheck: 'false',
          'data-pane-id': paneId,
          'data-doc-id': doc.id,
        },
        handleDOMEvents: {
          mousedown: (view, event) => this.handlePaginationGapPress(view, event),
          touchstart: (view, event) => this.handlePaginationGapPress(view, event),
          keydown: (view, event) => {
            this.onKeydown?.(event);
            return false;
          },
          focus: view => {
            if (!view.focused) {
              // The upstream focus timer can restore stale selection over new keyboard input.
              view.domObserver.stop();
              view.dom.classList.add('ProseMirror-focused');
              view.focused = true;
              view.domObserver.start();
              setTimeout(() => { if (view.docView && view.hasFocus() && !view.composing) view.domObserver.flush(); }, 20);
            }
            this.onFocus?.(paneId);
            return false;
          },
          compositionstart: view => {
            suspendCanvasManuscript(view);
            return false;
          },
          compositionend: () => {
            this.scheduleVisualPages(paneId);
            return false;
          },
        },
      },
      onCreate: () => this.scheduleVisualPages(paneId),
      onUpdate: ({ editor: updatedEditor, transaction }) => {
        if (transaction && !transaction.docChanged) {
          return;
        }
        suspendCanvasManuscript(updatedEditor.view);
        doc._needsModelSync = true;
        this.onChange?.({ paneId, doc, transaction });
        this.scheduleVisualPages(paneId);
        
        const settings = this.getSettings?.() || {};
        if (settings.typewriterMode) {
          const instance = [...this.instances.values()].find((inst) => inst.editor === updatedEditor);
          if (instance) this.applyTypewriterScroll(updatedEditor, instance);
        }
      },
      onSelectionUpdate: ({ editor: selectionEditor }) => {
        const instance = [...this.instances.values()].find((inst) => inst.editor === selectionEditor);
        if (instance) {
          if (selectionEditor.state.selection.empty) resumeCanvasManuscript(selectionEditor.view);
          else suspendCanvasManuscript(selectionEditor.view);
          updateActivePageHighlight(selectionEditor, instance.pageShell);
          const settings = this.getSettings?.() || {};
          if (settings.typewriterMode) {
            instance.pageShell.style.paddingBottom = '50vh';
            // Scroll logic removed from here so it only triggers when actually typing!
          } else {
            instance.pageShell.style.paddingBottom = '';
          }
        }
        this.onSelectionUpdate?.({ paneId, editor: selectionEditor });
      },
    });

    const instance = { paneId, docId: doc.id, editor, host, pageShell, overlay };
    this.instances.set(paneId, instance);
    const scroll = pageShell.closest('.editor-scroll-area');
    if (scroll && !scroll.closest('.kw-window-body')) {
      instance.wheel = new AbortController();
      bindManuscriptWheel(scroll, instance.wheel.signal);
    }
    if (this.getSettings?.()?.autoPaginate) paintInitialPaper(editor, pageShell);
    this.scheduleVisualPages(paneId);
    let measuredWidth = pageShell.getBoundingClientRect().width;
    instance.resizeObserver = new ResizeObserver(() => {
      const width = pageShell.getBoundingClientRect().width;
      if (Math.abs(width - measuredWidth) > .5) { measuredWidth = width; this.scheduleVisualPages(paneId); }
    });
    instance.resizeObserver.observe(pageShell);
    instance.onFontsLoaded = () => this.scheduleVisualPages(paneId);
    document.fonts.addEventListener('loadingdone', instance.onFontsLoaded);
    document.fonts.ready.then(() => { if (this.instances.get(paneId) === instance) this.scheduleVisualPages(paneId); });
    return instance;
  }

  syncDocFromEditor(paneId) {
    const instance = this.instances.get(paneId);
    if (!instance?.editor) return null;
    const doc = this.getDoc?.(instance.docId);
    if (doc) {
      if (writingLayout()) {
        const { pmJson, ast, text, words } = projectWritingDocument(instance.editor.state.doc);
        doc.pmJson = pmJson;
        doc.ast = ast;
        doc.summary = doc.description || buildSummaryFromText(text);
        instance.writingProjection = { ast, words };
      } else {
        instance.writingProjection = null;
        doc.pmJson = ensureTiptapBlockIds(instance.editor.getJSON());
        doc.ast = tiptapJsonToLegacyAst(doc.pmJson);
        doc.summary = doc.description || buildSummary(doc.ast);
      }
      doc._needsModelSync = false;
      return doc;
    }
    return null;
  }

  projectedWordCount(paneId, doc) {
    const projection = this.instances.get(paneId)?.writingProjection;
    if (writingLayout() && projection?.ast === doc.ast && !doc._needsModelSync) return projection.words;
  }

  updateAnalysis() {
    for (const { editor, paneId } of this.instances.values()) {
      editor.view.dispatch(editor.state.tr.setMeta(writerAnalysisKey, true).setMeta('addToHistory', false));
      this.scheduleVisualPages(paneId);
    }
  }

  updateCanvasTextOverlays() {
    for (const { editor } of this.instances.values()) syncCanvasTextOverlays(editor.view);
  }

  syncDocFromEditorByDocId(docId) {
    const instance = [...this.instances.values()].find(inst => inst.docId === docId);
    if (instance) {
      return this.syncDocFromEditor(instance.paneId);
    }
    return null;
  }

  applyDocumentContent(doc, { ast = null, pmJson = null, history = false, bookmarks = doc.bookmarks || [], updateContent = true } = {}) {
    if (ast) doc.ast = structuredClone(ast);
    if (pmJson) doc.pmJson = ensureTiptapBlockIds(pmJson);
    else delete doc.pmJson;
    const instances = [...this.instances.values()].filter(instance => instance.docId === doc.id);
    for (const instance of instances) {
      const before = bookmarkPluginKey.getState(instance.editor.state);
      const chain = instance.editor.chain().command(({ tr }) => { tr.setMeta('bookmarkDeletionApproved', true).setMeta('addToHistory', history); return true; });
      if (updateContent) chain.setContent(doc.pmJson || legacyAstToHtml(doc.ast), { emitUpdate: false });
      chain.command(({ tr }) => { tr.step(new BookmarkStep(before, normalizeBookmarks(bookmarks, editorIndex(tr.doc)))); return true; }).run();
      this.scheduleVisualPages(instance.paneId);
    }
    if (instances.length) this.syncDocFromEditor(instances[0].paneId);
    doc._needsModelSync = false;
    return doc;
  }

  applyTypewriterScroll(editor, instance) {
    if (!editor.view.state.selection.empty) return;

    requestAnimationFrame(() => {
      const { view } = editor;
      const coords = view.coordsAtPos(view.state.selection.head);
      const scrollContainer = instance.pageShell.closest('.editor-scroll-area') || instance.pageShell.parentElement;
      
      if (scrollContainer && coords) {
        const scRect = scrollContainer.getBoundingClientRect();
        const targetCenterY = scRect.top + (scRect.height / 2) - 20;
        
        const currentScroll = scrollContainer._twFloatScrollTop ?? scrollContainer.scrollTop;
        const targetScrollTop = Math.round(currentScroll + coords.top - targetCenterY);
        
        if (!scrollContainer._twAnim && Math.abs(currentScroll - targetScrollTop) < 15) {
          return;
        }
        
        scrollContainer._twTargetScrollTop = targetScrollTop;
        
        if (scrollContainer._twAnim) {
          return;
        }
        
        if (scrollContainer.style.scrollBehavior !== 'auto') {
          scrollContainer._twOriginalScrollBehavior = scrollContainer.style.scrollBehavior;
          scrollContainer.style.scrollBehavior = 'auto';
        }
        
        scrollContainer._twFloatScrollTop = currentScroll;
        let lastTime = performance.now();
        
        const animate = (time) => {
          const dt = Math.min(0.05, (time - lastTime) / 1000);
          lastTime = time;
          
          const current = scrollContainer._twFloatScrollTop;
          const target = scrollContainer._twTargetScrollTop;
          const diff = target - current;
          const absDiff = Math.abs(diff);
          
          if (absDiff < 0.5) {
            scrollContainer.scrollTop = target;
            if (scrollContainer._twOriginalScrollBehavior !== undefined) {
              scrollContainer.style.scrollBehavior = scrollContainer._twOriginalScrollBehavior;
              delete scrollContainer._twOriginalScrollBehavior;
            }
            scrollContainer._twFloatScrollTop = null;
            scrollContainer._twAnim = null;
            return;
          }
          
          const lambda = 12 + Math.min(8, Math.max(0, (absDiff - 50) / 150) * 8);
          const factor = 1 - Math.exp(-dt * lambda);
          
          const next = current + diff * factor;
          scrollContainer._twFloatScrollTop = next;
          scrollContainer.scrollTop = Math.round(next);
          
          scrollContainer._twAnim = requestAnimationFrame(animate);
        };
        
        scrollContainer._twAnim = requestAnimationFrame(animate);
      }
    });
  }

  setEditable(paneId, editable) {
    const instance = this.instances.get(paneId);
    if (instance) {
      instance.editor.setOptions({ editable });
    }
  }

  destroy(paneId) {
    const instance = this.instances.get(paneId);
    if (!instance) return;
    cancelAnimationFrame(this.visualPageRaf.get(paneId));
    this.visualPageRaf.delete(paneId);
    refreshCanvasManuscript(instance.editor.view, instance.pageShell, false);
    disposeVisualPagination(instance.editor);
    instance.wheel?.abort();
    instance.pageShell.closest('.editor-scroll-area')?.removeEventListener('scroll', instance.onResizeScroll);
    instance.resizeObserver?.disconnect();
    document.fonts.removeEventListener('loadingdone', instance.onFontsLoaded);
    instance.editor.destroy();
    this.instances.delete(paneId);
  }

  destroyMissing(activePaneIds = []) {
    const active = new Set(activePaneIds);
    [...this.instances.keys()].forEach((paneId) => {
      if (!active.has(paneId)) this.destroy(paneId);
    });
  }

  get(paneId) {
    return this.instances.get(paneId)?.editor || null;
  }

  isSelectionRendered(paneId) {
    const editor = this.get(paneId);
    const viewport = editor && paginationPluginKey.getState(editor.state)?.viewport;
    return !viewport || (editor.state.selection.head >= viewport.from && (editor.state.selection.head < viewport.to || viewport.to === editor.state.doc.content.size - 1));
  }

  visiblePaginationCaret(editable, range, viewport) {
    if (!this.getSettings?.()?.autoPaginate) return null;
    const view = this.getByElement(editable)?.view;
    if (!view?.dom.contains(range.startContainer)) return null;
    const pos = view.posAtDOM(range.startContainer, range.startOffset);
    if (!paginationPluginKey.getState(view.state)?.pageBreaks.some(item => item.pos === pos)) return null;
    // A break position belongs to both sheets. Keep the native affinity while it is visible.
    for (const side of [1, -1]) {
      const rect = view.coordsAtPos(pos, side);
      if (rect.top >= viewport.top && rect.bottom <= viewport.bottom
        && rect.left >= viewport.left && rect.right <= viewport.right) return rect;
    }
    return null;
  }

  getByDocId(docId) {
    return [...this.instances.values()].find((instance) => instance.docId === docId)?.editor || null;
  }

  getByElement(element) {
    const host = element?.closest?.('.page-content');
    if (!host) return null;
    return [...this.instances.values()].find((instance) => instance.host === host)?.editor || null;
  }

  paginationGapAtCoords(view, x, y) {
    if (!this.getSettings?.()?.autoPaginate) return null;
    const bounds = view.dom.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right) return null;
    for (const item of paginationPluginKey.getState(view.state)?.pageBreaks || []) {
      const after = view.coordsAtPos(item.pos, 1), top = after.top - item.height;
      if (y >= top && y < after.top) return { pos: item.pos, side: y < (top + after.top) / 2 ? -1 : 1 };
    }
    return null;
  }

  rangeAtPaginationGap(x, y) {
    const editor = this.getByElement(document.elementFromPoint(x, y));
    if (!editor || editor.isDestroyed) return null;
    const boundary = this.paginationGapAtCoords(editor.view, x, y);
    if (!boundary) return null;
    const selection = TextSelection.findFrom(editor.state.doc.resolve(boundary.pos), boundary.side, true);
    if (!selection) return null;
    const point = editor.view.domAtPos(selection.head, boundary.side), range = document.createRange();
    range.setStart(point.node, point.offset); range.collapse(true);
    return range;
  }

  handlePaginationGapPress(view, event) {
    if (event.type === 'mousedown' && event.button !== 0) return false;
    const point = event.touches?.[0] || event;
    const boundary = this.paginationGapAtCoords(view, point.clientX, point.clientY);
    if (!boundary) return false;
    const selection = TextSelection.findFrom(view.state.doc.resolve(boundary.pos), boundary.side, true);
    if (!selection) return false;
    event.preventDefault();
    view.dispatch(view.state.tr.setSelection(selection)); view.focus();
    const dom = view.domAtPos(selection.head, boundary.side);
    view.dom.ownerDocument.getSelection().setBaseAndExtent(dom.node, dom.offset, dom.node, dom.offset);
    return true;
  }

  scheduleVisualPages(paneId) {
    const instance = this.instances.get(paneId);
    if (!instance) return;
    if (this.visualPageRaf.has(paneId)) return;
    const raf = requestAnimationFrame(() => {
      this.flushVisualPages(paneId);
    });
    this.visualPageRaf.set(paneId, raf);
  }

  flushVisualPages(paneId) {
    const instance = this.instances.get(paneId);
    if (!instance) return;
    cancelAnimationFrame(this.visualPageRaf.get(paneId)); this.visualPageRaf.delete(paneId);
    if (instance.editor.isDestroyed || instance.editor.view.composing) return;
    const settings = this.getSettings?.() || {};
    const canvas = settings.experimentalRustWritingEngine && settings.experimentalCanvasManuscript
      && !!writingLayout() && canvasManuscriptAvailable(instance.editor.view);
    instance.pageShell.classList.toggle('canvas-manuscript-layout', canvas);
    calculateVisualPages({ editor: instance.editor, pageShell: instance.pageShell, overlay: instance.overlay, flexible: !settings.autoPaginate, motion: this.motion, canvas });
    refreshCanvasManuscript(instance.editor.view, instance.pageShell, canvas);
    this.onVisualPagesCalculated?.({ paneId, editor: instance.editor });
  }

  beginWorkspaceResize() {
    if (!this.getSettings?.()?.autoPaginate) return;
    for (const [paneId, instance] of this.instances) {
      beginVisualResize(instance.editor, instance.pageShell);
      instance.onResizeScroll = () => this.flushVisualPages(paneId);
      instance.pageShell.closest('.editor-scroll-area')?.addEventListener('scroll', instance.onResizeScroll, { passive: true });
      this.flushVisualPages(paneId);
    }
  }

  endWorkspaceResize() {
    for (const instance of this.instances.values()) instance.pageShell.closest('.editor-scroll-area')?.removeEventListener('scroll', instance.onResizeScroll);
  }

  setSelectionFromRange(paneId, range) {
    const editor = this.get(paneId);
    if (!editor || !range || !editor.view.dom.contains(range.startContainer) || !editor.view.dom.contains(range.endContainer)) return false;
    const from = editor.view.posAtDOM(range.startContainer, range.startOffset);
    const to = editor.view.posAtDOM(range.endContainer, range.endOffset);
    return editor.commands.setTextSelection({ from, to });
  }

  selectionRange(paneId) {
    const editor = this.get(paneId);
    if (!editor) return null;
    const { from, to } = editor.state.selection;
    const start = editor.view.domAtPos(from), end = editor.view.domAtPos(to);
    const range = document.createRange();
    range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset);
    return range;
  }

  runCommand(paneId, command, value = null, range = null) {
    const editor = this.get(paneId);
    if (!editor) return false;
    const chain = editor.chain().focus();
    if (range && editor.view.dom.contains(range.startContainer) && editor.view.dom.contains(range.endContainer)) {
      chain.setTextSelection({ from: editor.view.posAtDOM(range.startContainer, range.startOffset), to: editor.view.posAtDOM(range.endContainer, range.endOffset) });
    }
    if (command === 'bold') return chain.toggleBold().run();
    if (command === 'italic') return chain.toggleItalic().run();
    if (command === 'underline') return chain.toggleUnderline().run();
    if (command === 'strikeThrough') return chain.toggleStrike().run();
    if (command === 'undo') return editor.commands.undo();
    if (command === 'redo') return editor.commands.redo();
    if (command === 'justifyLeft') return chain.setTextAlign('left').run();
    if (command === 'justifyCenter') return chain.setTextAlign('center').run();
    if (command === 'justifyFull') return chain.setTextAlign('justify').run();
    if (command === 'formatBlock') {
      if (value === 'heading') return chain.toggleHeading({ level: 2 }).run();
      if (value === 'quote') return chain.toggleBlockquote().run();
      return chain.setParagraph().run();
    }
    return false;
  }

  insertText(paneId, text) {
    const editor = this.get(paneId);
    if (!editor) return false;
    return editor.chain().focus().insertContent(text).run();
  }
}
