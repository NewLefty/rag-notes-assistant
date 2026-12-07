import { createHash } from 'node:crypto';

// Rough token count. Close enough for sizing chunks; real token counts come from the API usage fields.
export const estimateTokens = (text) => Math.ceil(text.length / 4);

export function chunkId(indexName, vault, notePath, n) {
  return createHash('sha1').update(`${indexName}|${vault}|${notePath}|${n}`).digest('hex').slice(0, 16);
}

// Splits a note into sections at markdown headings (# to ######), ignoring lines inside code fences.
// Each section keeps its heading trail, for example "Consent Mode v2 > Basic vs Advanced".
export function splitSections(text) {
  const sections = [];
  const trail = [];
  let current = { trail: [], lines: [] };
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      if (current.lines.join('').trim()) sections.push(current);
      const level = m[1].length;
      trail.length = level - 1;
      trail[level - 1] = m[2].replace(/\*\*/g, '').trim();
      current = { trail: trail.filter(Boolean), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.join('').trim()) sections.push(current);
  return sections.map((s) => ({ heading: s.trail.join(' > '), body: s.lines.join('\n').trim() }));
}

// Splits text that is too long into pieces of at most maxTokens, at paragraph breaks, then line breaks,
// then spaces. Each piece after the first starts with the tail of the previous one (overlap).
export function splitLong(text, maxTokens, overlapTokens) {
  if (estimateTokens(text) <= maxTokens) return [text];
  const units = [];
  for (const para of text.split(/\n{2,}/)) {
    if (estimateTokens(para) <= maxTokens) units.push(para);
    else {
      for (const line of para.split('\n')) {
        if (estimateTokens(line) <= maxTokens) units.push(line);
        else units.push(...splitWords(line, maxTokens, 0));
      }
    }
  }
  const pieces = [];
  let buf = [];
  const size = (arr) => estimateTokens(arr.join('\n\n'));
  for (const u of units) {
    if (buf.length && size([...buf, u]) > maxTokens) {
      pieces.push(buf.join('\n\n'));
      const tail = tailText(buf.join('\n\n'), overlapTokens);
      buf = tail ? [tail] : [];
      if (buf.length && size([...buf, u]) > maxTokens) buf = [];
    }
    buf.push(u);
  }
  if (buf.length) pieces.push(buf.join('\n\n'));
  return pieces;
}

function splitWords(text, maxTokens, overlapTokens) {
  const words = text.split(/\s+/).filter(Boolean);
  const pieces = [];
  let start = 0;
  const maxChars = maxTokens * 4;
  const overlapChars = overlapTokens * 4;
  while (start < words.length) {
    let end = start;
    let len = 0;
    while (end < words.length && len + words[end].length + 1 <= maxChars) len += words[end++].length + 1;
    if (end === start) end = start + 1;
    pieces.push(words.slice(start, end).join(' '));
    if (end >= words.length) break;
    let back = end;
    let olen = 0;
    while (back > start + 1 && olen + words[back - 1].length + 1 <= overlapChars) olen += words[--back].length + 1;
    start = back;
  }
  return pieces;
}

// Last ~n tokens of text, starting at a word boundary.
export function tailText(text, overlapTokens) {
  if (!overlapTokens) return '';
  const chars = overlapTokens * 4;
  if (text.length <= chars) return text;
  const cut = text.slice(-chars);
  const sp = cut.indexOf(' ');
  return sp === -1 ? cut : cut.slice(sp + 1);
}

// Heading-based chunking: one chunk per section; short neighbouring sections are merged until they reach
// minTokens; long sections are split with overlap. The heading trail is put at the top of each chunk so
// both the embedding and the keyword index see it.
export function chunkByHeadings(note, indexName, { minTokens, maxTokens, overlapTokens }) {
  const sections = splitSections(note.text);
  const groups = [];
  let group = null;
  for (const s of sections) {
    if (group && estimateTokens(group.body) < minTokens && estimateTokens(group.body + s.body) <= maxTokens) {
      group.body += `\n\n${s.heading ? `## ${s.heading.split(' > ').pop()}\n` : ''}${s.body}`;
      group.extra.push(s.heading);
    } else {
      group = { heading: s.heading, body: s.body, extra: [] };
      groups.push(group);
    }
  }
  const chunks = [];
  for (const g of groups) {
    const title = g.heading || note.path.replace(/\.md$/, '').split('/').pop();
    for (const piece of splitLong(g.body, maxTokens, overlapTokens)) {
      const content = `${title}\n\n${piece}`;
      chunks.push(makeChunk(note, indexName, chunks.length, title, content));
    }
  }
  return chunks;
}

// Fixed-size chunking: the note as one stream of words, cut every targetTokens with overlap, ignoring
// headings. The nearest heading above each chunk is kept only as a label for citations.
export function chunkFixed(note, indexName, { targetTokens, overlapTokens }) {
  const pieces = splitWords(note.text, targetTokens, overlapTokens);
  const sections = splitSections(note.text);
  const flat = note.text.replace(/\s+/g, ' ');
  const anchors = [];
  let pos = 0;
  for (const s of sections) {
    const probe = s.body.replace(/\s+/g, ' ').slice(0, 60);
    const at = probe ? flat.indexOf(probe, pos) : -1;
    if (at !== -1) {
      anchors.push({ at, heading: s.heading });
      pos = at;
    }
  }
  const chunks = [];
  let searchFrom = 0;
  for (const piece of pieces) {
    const at = flat.indexOf(piece.slice(0, 80), searchFrom);
    if (at !== -1) searchFrom = at;
    const anchor = anchors.filter((a) => a.at <= Math.max(at, 0)).pop() || anchors[0];
    const label = anchor?.heading || note.path.replace(/\.md$/, '').split('/').pop();
    chunks.push(makeChunk(note, indexName, chunks.length, label, piece));
  }
  return chunks;
}

function makeChunk(note, indexName, n, heading, content) {
  return {
    id: chunkId(indexName, note.vault, note.path, n),
    index_name: indexName,
    vault: note.vault,
    path: note.path,
    heading,
    content,
    token_estimate: estimateTokens(content),
  };
}

export function chunkNote(note, indexName, cfg) {
  if (cfg.chunker === 'heading') return chunkByHeadings(note, indexName, cfg);
  if (cfg.chunker === 'fixed') return chunkFixed(note, indexName, cfg);
  throw new Error(`Unknown chunker ${cfg.chunker}`);
}
