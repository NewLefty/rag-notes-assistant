import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
// Tests set NOTES_SKIP_DOTENV so they never pick up real keys and never call a paid API.
if (existsSync(envFile) && !process.env.NOTES_SKIP_DOTENV) process.loadEnvFile(envFile);

const notesHome = process.env.NOTES_HOME || homedir();

// Only each vault's wiki/ folder is indexed, never raw/ (copied articles and transcripts).
export const VAULTS = [
  { name: 'Google Brain', dir: path.join(notesHome, 'Google Brain', 'wiki') },
  { name: 'Meta Brain', dir: path.join(notesHome, 'Meta Brain', 'wiki') },
  { name: 'Airtable Brain', dir: path.join(notesHome, 'Airtable Brain', 'wiki') },
  { name: 'Local AI Visibility Brain', dir: path.join(notesHome, 'Local AI Visibility Brain', 'wiki') },
];

// Files left out entirely (approved 2026-12-04). Paths are relative to a vault's wiki/ folder.
// hot.md is each vault's working cache about the last update run, not knowledge.
export const EXCLUDE_FILES = ['hot.md'];

// Text removed or replaced before indexing, and terms that must never reach the index.
// They name real clients, so they live in a private file that is never committed:
// redactions.local.json (shape in redactions.example.json). Indexing refuses to run without it.
export const REDACTIONS_FILE = process.env.NOTES_REDACTIONS || path.join(ROOT, 'redactions.local.json');

export function loadRedactions(file = REDACTIONS_FILE) {
  if (!existsSync(file)) {
    throw new Error(`No redaction file at ${file}. Indexing needs it so client names never reach the index. See redactions.example.json.`);
  }
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(data.redactions) || !Array.isArray(data.banned_terms)) {
    throw new Error('Redaction file needs "redactions" and "banned_terms" arrays.');
  }
  return data;
}

// Two chunkers, compared in docs/experiments.md. Sizes are estimated tokens (characters / 4).
export const INDEXES = {
  'heading-v1': { chunker: 'heading', minTokens: 300, maxTokens: 800, overlapTokens: 60 },
  'fixed-v1': { chunker: 'fixed', targetTokens: 420, overlapTokens: 60 },
};
export const DEFAULT_INDEX = process.env.NOTES_INDEX || 'heading-v1';
// Defaults chosen from the eval (docs/experiments.md): heading chunks with vector-only search.
export const DEFAULT_MODE = process.env.NOTES_RETRIEVAL || 'vector';
export const TOP_K = 8;

export const MODELS = {
  answer: 'claude-haiku-5-5',
  judge: 'claude-sonnet-5-5',
  embed: 'mongodb/voyage-4',
};
export const EMBED_DIMENSIONS = 1024;

// USD per million tokens, read 2026-12-04 from platform.claude.com/docs/en/about-claude/pricing
// and the OpenRouter embeddings catalog (openrouter.ai/api/v1/embeddings/models).
export const PRICES = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, inputLong: 0.5, outputLong: 2.5, longAbove: 100_000 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'mongodb/voyage-4': { input: 0.06 },
};

export function requireEnv(...names) {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) {
    throw new Error(`Missing ${missing.join(', ')}. Add ${missing.length > 1 ? 'them' : 'it'} to notes-assistant/.env (see .env.example).`);
  }
}
