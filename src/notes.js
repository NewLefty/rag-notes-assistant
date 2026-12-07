import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { EXCLUDE_FILES } from './config.js';

export function stripFrontmatter(text) {
  if (!text.startsWith('---\n')) return text;
  const end = text.indexOf('\n---', 4);
  if (end === -1) return text;
  return text.slice(text.indexOf('\n', end + 1) + 1);
}

// [[wiki/sources/foo-bar]] -> foo-bar ; [[Page|Label]] -> Label. Keeps the words, drops the link syntax.
export function cleanLinks(text) {
  return text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) => label || target.split('/').pop());
}

export function applyRedactions(vault, relPath, text, redactions) {
  let out = text;
  const applied = [];
  for (const r of redactions) {
    if (r.vault !== vault || r.path !== relPath) continue;
    if (!out.includes(r.find)) throw new Error(`Redaction text not found in ${vault}/${relPath}. The note changed; update redactions.local.json.`);
    out = out.split(r.find).join(r.replace);
    applied.push(r.find);
  }
  return { text: out, applied };
}

export function findBannedTerms(text, bannedTerms) {
  const lower = text.toLowerCase();
  return bannedTerms.filter((t) => lower.includes(t.toLowerCase()));
}

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else if (name.endsWith('.md')) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

// Reads every note to index. Returns { vault, path, text } with frontmatter removed and redactions applied.
export function loadNotes(vaults, redactionData) {
  const notes = [];
  const skipped = [];
  let redactionsApplied = 0;
  for (const v of vaults) {
    for (const rel of walk(v.dir)) {
      if (EXCLUDE_FILES.includes(rel)) {
        skipped.push(`${v.name}/${rel}`);
        continue;
      }
      const raw = readFileSync(path.join(v.dir, rel), 'utf8');
      const { text, applied } = applyRedactions(v.name, rel, raw, redactionData.redactions);
      redactionsApplied += applied.length;
      notes.push({ vault: v.name, path: rel, text: cleanLinks(stripFrontmatter(text)) });
    }
  }
  const expected = redactionData.redactions.length;
  if (redactionsApplied !== expected) {
    throw new Error(`Applied ${redactionsApplied} of ${expected} redactions. A redacted note is missing; check redactions.local.json.`);
  }
  return { notes, skipped };
}
