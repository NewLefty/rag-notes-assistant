import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRedactions } from '../src/config.js';
import { applyRedactions, cleanLinks, findBannedTerms, loadNotes, stripFrontmatter } from '../src/notes.js';
import { chunkByHeadings, chunkFixed, estimateTokens, splitLong, splitSections } from '../src/chunk.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureVault = [{ name: 'Fixture Brain', dir: path.join(here, 'fixtures/vault/wiki') }];
const fixtureRedactions = loadRedactions(path.join(here, 'fixtures/redactions.json'));

test('frontmatter is removed and wiki links keep only their words', () => {
  const text = '---\ntype: x\n---\n\n# Title\n\nSee [[wiki/sources/foo-bar]] and [[Page|the label]].';
  const out = cleanLinks(stripFrontmatter(text));
  assert.ok(!out.includes('type: x'));
  assert.ok(out.includes('See foo-bar and the label.'));
});

test('excluded files are skipped and redactions are applied before chunking', () => {
  const { notes, skipped } = loadNotes(fixtureVault, fixtureRedactions);
  assert.deepEqual(skipped, ['Fixture Brain/hot.md']);
  assert.equal(notes.length, 1);
  assert.ok(notes[0].text.includes('[a client] asked'));
  assert.deepEqual(findBannedTerms(notes[0].text, fixtureRedactions.banned_terms), []);
});

test('indexing stops if a redaction no longer matches its note', () => {
  const stale = { ...fixtureRedactions, redactions: [{ ...fixtureRedactions.redactions[0], find: 'Text that is gone' }] };
  assert.throws(() => loadNotes(fixtureVault, stale), /Redaction text not found/);
});

test('indexing stops if a redacted note is missing', () => {
  const extra = {
    ...fixtureRedactions,
    redactions: [...fixtureRedactions.redactions, { vault: 'Fixture Brain', path: 'gone.md', find: 'x', replace: '' }],
  };
  assert.throws(() => loadNotes(fixtureVault, extra), /Applied 1 of 2 redactions/);
});

test('banned terms are found case-insensitively', () => {
  assert.deepEqual(findBannedTerms('notes about example client work', ['Example Client']), ['Example Client']);
  const { text } = applyRedactions('V', 'a.md', 'Hi Example Client Co', [{ vault: 'V', path: 'a.md', find: 'Example Client Co', replace: 'x' }]);
  assert.equal(text, 'Hi x');
});

test('a missing redaction file stops indexing', () => {
  assert.throws(() => loadRedactions('/nonexistent/redactions.json'), /No redaction file/);
});

test('sections follow headings, keep the heading trail and ignore # inside code fences', () => {
  const { notes } = loadNotes(fixtureVault, fixtureRedactions);
  const sections = splitSections(notes[0].text);
  assert.deepEqual(
    sections.map((s) => s.heading),
    ['Sample Tracking Note', 'Sample Tracking Note > Deduplication window', 'Sample Tracking Note > Code example'],
  );
  assert.ok(sections[2].body.includes('# not a heading inside a code fence'));
});

test('heading chunks put the heading trail first and merge short sections', () => {
  const { notes } = loadNotes(fixtureVault, fixtureRedactions);
  const chunks = chunkByHeadings(notes[0], 'heading-test', { minTokens: 300, maxTokens: 800, overlapTokens: 60 });
  assert.equal(chunks.length, 1, 'three short sections merge into one chunk');
  assert.ok(chunks[0].content.startsWith('Sample Tracking Note\n'));
  assert.ok(chunks[0].content.includes('48 hours'));
  assert.equal(chunks[0].path, 'tracking/sample-note.md');
});

test('long sections are split under the size limit, with overlap between pieces', () => {
  const para = (n) => `Paragraph ${n} ` + 'word '.repeat(150);
  const body = Array.from({ length: 8 }, (_, i) => para(i)).join('\n\n');
  const note = { vault: 'V', path: 'long.md', text: `# Long\n\n${body}` };
  const chunks = chunkByHeadings(note, 'heading-test', { minTokens: 300, maxTokens: 400, overlapTokens: 60 });
  assert.ok(chunks.length >= 3);
  for (const c of chunks) assert.ok(c.token_estimate <= 400 + estimateTokens('Long\n\n'), `chunk too big: ${c.token_estimate}`);
  const firstTail = chunks[0].content.slice(-40);
  assert.ok(chunks[1].content.includes(firstTail.trim().split(' ').slice(-3).join(' ')), 'second chunk starts with the end of the first');
});

test('splitLong breaks a giant single line at word boundaries', () => {
  const pieces = splitLong('x'.repeat(10) + ' ' + 'word '.repeat(2000), 300, 0);
  assert.ok(pieces.length > 1);
  for (const p of pieces) assert.ok(estimateTokens(p) <= 300);
});

test('fixed chunks ignore headings, stay near the target size and keep a heading label', () => {
  const body = Array.from({ length: 6 }, (_, i) => `## Part ${i}\n\n` + `fact${i} `.repeat(200)).join('\n\n');
  const note = { vault: 'V', path: 'fixed.md', text: `# Fixed\n\n${body}` };
  const chunks = chunkFixed(note, 'fixed-test', { targetTokens: 300, overlapTokens: 40 });
  assert.ok(chunks.length > 3);
  for (const c of chunks) assert.ok(c.token_estimate <= 300);
  assert.ok(chunks.every((c) => c.heading.startsWith('Fixed')));
  assert.ok(!chunks[0].content.startsWith('Fixed\n\n'), 'no heading prefix added');
});

test('chunk ids are stable and unique', () => {
  const { notes } = loadNotes(fixtureVault, fixtureRedactions);
  const a = chunkByHeadings(notes[0], 'x', { minTokens: 10, maxTokens: 800, overlapTokens: 0 });
  const b = chunkByHeadings(notes[0], 'x', { minTokens: 10, maxTokens: 800, overlapTokens: 0 });
  assert.deepEqual(a.map((c) => c.id), b.map((c) => c.id));
  assert.equal(new Set(a.map((c) => c.id)).size, a.length);
});
