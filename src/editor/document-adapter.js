import { blockText, countWords, escapeHtml, uid } from '../core/utils.js';

const INLINE_MARK_TAGS = {
  bold: ['strong', 'b'],
  italic: ['em', 'i'],
  underline: ['u'],
  strike: ['s', 'strike'],
};

export function legacyAstToHtml(ast = { blocks: [] }) {
  const blocks = Array.isArray(ast?.blocks) ? ast.blocks : [];
  if (!blocks.length) return '<p><br></p>';
  return blocks.map((block) => {
    const attrs = [
      `data-block-id="${escapeHtml(block.id || uid('block'))}"`,
      block.align && block.align !== 'left' ? `style="text-align:${escapeHtml(block.align)}"` : '',
    ].filter(Boolean).join(' ');
    const html = String(block.html || '<br>');
    if (block.type === 'heading') {
      const level = Math.max(1, Math.min(3, Number(block.level || 2)));
      return `<h${level} ${attrs}>${html}</h${level}>`;
    }
    if (block.type === 'quote') return `<blockquote ${attrs}>${html}</blockquote>`;
    if (block.type === 'divider') return `<hr ${attrs}>`;
    if (block.type === 'code') return `<pre ${attrs}><code>${html}</code></pre>`;
    return `<p ${attrs}>${html}</p>`;
  }).join('');
}

export function tiptapJsonToLegacyAst(pmJson = null) {
  const content = Array.isArray(pmJson?.content) ? pmJson.content : [];
  const blocks = content.flatMap((node) => jsonNodeToLegacyBlocks(node));
  return {
    type: 'doc',
    blocks: blocks.length ? blocks : [{ id: uid('block'), type: 'paragraph', align: 'left', html: '<br>' }],
  };
}

export function ensureTiptapBlockIds(pmJson = null) {
  if (!pmJson || typeof pmJson !== 'object') return pmJson;
  const copy = structuredClone(pmJson);
  assignBlockIds(copy);
  return copy;
}

function assignBlockIds(copy) {
  let index = 0;
  const seenIds = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (['paragraph', 'heading', 'blockquote', 'horizontalRule', 'codeBlock'].includes(node.type)) {
      node.attrs = { ...(node.attrs || {}) };
      if (!node.attrs.blockId || seenIds.has(node.attrs.blockId)) {
        node.attrs.blockId = uid('block');
      }
      seenIds.add(node.attrs.blockId);
      node.attrs.blockOrder = index;
      index += 1;
    }
    (node.content || []).forEach(visit);
  };
  visit(copy);
}

const projectedBlocks = new WeakMap();

export function projectWritingDocument(doc) {
  const pmJson = doc.toJSON();
  assignBlockIds(pmJson);
  if (pmJson.attrs) pmJson.attrs = structuredClone(pmJson.attrs);
  if (pmJson.marks) pmJson.marks = structuredClone(pmJson.marks);
  const blocks = [], text = [];
  let words = 0;
  doc.forEach((node, _, index) => {
    let json = pmJson.content[index];
    // A plain paragraph only contains owned arrays, text, and scalar attributes after normalization.
    if (json.type !== 'paragraph' || json.marks || json.content?.some(child => child.type !== 'text' || child.marks)
      || Object.values(json.attrs).some(value => value !== null && typeof value === 'object')) {
      json = pmJson.content[index] = structuredClone(json);
    }
    let cached = projectedBlocks.get(node);
    if (!cached || cached.id !== json.attrs?.blockId) {
      const legacy = jsonNodeToLegacyBlocks(json);
      const fragments = legacy.map(blockText);
      cached = { id: json.attrs?.blockId, legacy, text: fragments, words: fragments.reduce((sum, fragment) => sum + countWords(fragment), 0) };
      if (cached.id && node.type.name !== 'blockquote') projectedBlocks.set(node, cached);
    }
    for (const block of cached.legacy) blocks.push({ ...block });
    text.push(...cached.text);
    words += cached.words;
  });
  const ast = blocks.length ? { type: 'doc', blocks } : tiptapJsonToLegacyAst(pmJson);
  return { pmJson, ast, text: text.join('\n\n'), words };
}

export function plainTextFromTiptapJson(pmJson = null) {
  const parts = [];
  walkTiptapNode(pmJson, (node) => {
    if (node.type === 'text') parts.push(node.text || '');
    if (node.type === 'hardBreak') parts.push('\n');
    if (isBlockNode(node) && parts.length && !parts.at(-1).endsWith('\n\n')) parts.push('\n\n');
  });
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

function jsonNodeToLegacyBlocks(node) {
  if (!node || typeof node !== 'object') return [];
  if (node.type === 'blockquote') {
    const quoteHtml = (node.content || []).map(child => {
      const id = child.attrs?.blockId || uid('block');
      return `<p data-block-id="${escapeHtml(id)}">${inlineHtmlFromChildren(child.content || [])}</p>`;
    }).join('');
    return [legacyBlock('quote', node, quoteHtml)];
  }
  if (node.type === 'horizontalRule') return [legacyBlock('divider', node, '<br>')];
  if (node.type === 'codeBlock') return [legacyBlock('code', node, inlineHtmlFromChildren(node.content || []))];
  if (node.type === 'heading') return [legacyBlock('heading', node, inlineHtmlFromChildren(node.content || []))];
  if (node.type === 'paragraph') return [legacyBlock('paragraph', node, inlineHtmlFromChildren(node.content || []))];
  if (isBlockNode(node)) return [legacyBlock('paragraph', node, inlineHtmlFromChildren(node.content || []))];
  return [];
}

function legacyBlock(type, node, html) {
  return {
    id: String(node.attrs?.blockId || node.attrs?.id || uid('block')),
    type,
    align: node.attrs?.textAlign || node.attrs?.align || 'left',
    html: html || '<br>',
    ...(type === 'heading' && node.attrs?.level !== 2 ? { level: node.attrs?.level || 2 } : {}),
  };
}

function inlineHtmlFromChildren(children = []) {
  const html = children.map((child) => inlineHtmlFromNode(child)).join('');
  return html.trim() ? html : '<br>';
}

function inlineHtmlFromNode(node) {
  if (!node) return '';
  if (node.type === 'hardBreak') return '<br>';
  if (node.type !== 'text') return inlineHtmlFromChildren(node.content || []);
  let value = escapeHtml(node.text || '');
  (node.marks || []).forEach((mark) => {
    if (mark.type === 'bold') value = `<strong>${value}</strong>`;
    if (mark.type === 'italic') value = `<em>${value}</em>`;
    if (mark.type === 'underline') value = `<u>${value}</u>`;
    if (mark.type === 'strike') value = `<s>${value}</s>`;
  });
  return value;
}

function walkTiptapNode(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  (node.content || []).forEach((child) => walkTiptapNode(child, visit));
}

function isBlockNode(node) {
  return ['paragraph', 'heading', 'blockquote', 'codeBlock', 'horizontalRule'].includes(node?.type);
}

export function inlineTagNamesForMark(markType) {
  return INLINE_MARK_TAGS[markType] || [];
}


export function textToLegacyAst(text = '') {
  const raw = String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (!raw) {
    return {
      type: 'doc',
      blocks: [{ id: uid('block'), type: 'paragraph', align: 'left', html: '<br>' }],
    };
  }
  const chunks = raw.includes('\n\n') ? raw.split(/\n{2,}/) : raw.split('\n');
  const blocks = chunks.map((chunk) => {
    const html = chunk.split('\n').map((l) => escapeHtml(l)).join('<br>') || '<br>';
    return {
      id: uid('block'),
      type: 'paragraph',
      align: 'left',
      html,
    };
  });
  return {
    type: 'doc',
    blocks: blocks.length ? blocks : [{ id: uid('block'), type: 'paragraph', align: 'left', html: '<br>' }],
  };
}
