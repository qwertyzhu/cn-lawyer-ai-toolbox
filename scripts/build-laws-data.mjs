import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'public', 'data', 'laws-offline.json');
const MANIFEST_FILE = path.join(ROOT, 'public', 'data', 'laws-manifest.json');

const COUNTS_FILE = path.join(ROOT, 'src', 'data', 'legalDataManifest.ts');

/** Keeps the bundled count constants (shown before the corpus loads) in step with the corpus. */
function syncCountConstants(corpus) {
  const src = fs.readFileSync(COUNTS_FILE, 'utf8');
  const next = src
    .replace(/(OFFLINE_LAW_ARTICLE_COUNT = )\d+/, `$1${corpus.totalArticles}`)
    .replace(/(OFFLINE_LAW_DOC_COUNT = )\d+/, `$1${corpus.companionDocs.length + 1}`);
  if (next !== src) fs.writeFileSync(COUNTS_FILE, next);
}

/** The app downloads laws-offline.json only when its SHA-256 and counts match this manifest. */
function writeManifest(corpus) {
  syncCountConstants(corpus);
  const bytes = fs.readFileSync(OUT_FILE);
  const manifest = {
    schema: 1,
    dataAsOf: corpus.dataAsOf || corpus.generatedAt || '',
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    docCount: corpus.docCount,
    totalArticles: corpus.totalArticles,
  };
  fs.writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);
}
const OPTIONAL_SOURCE = process.env.LAWS_CORPUS_SOURCE || '';

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });

/** Structural checks so a stale or broken corpus fails the build instead of shipping silently. */
function validateCorpus(c) {
  const errors = [];
  const civil = c.civilArticles || [];
  if (civil.length !== 1260) errors.push(`civilArticles: expected 1260, got ${civil.length}`);
  civil.forEach((a, i) => {
    if (a.no !== i + 1) errors.push(`civil article ${i + 1} out of order (${a.no})`);
    if (!String(a.text || '').trim()) errors.push(`civil article ${a.no} has no text`);
  });
  let total = civil.length;
  const ids = new Set();
  const today = new Date().toISOString().slice(0, 10);
  for (const d of c.companionDocs || []) {
    if (ids.has(d.id)) errors.push(`duplicate doc id ${d.id}`);
    ids.add(d.id);
    if (!['current', 'pending', 'amended', 'repealed'].includes(d.status)) errors.push(`${d.id}: bad status ${d.status}`);
    if (d.status === 'current' && d.effectiveFrom && d.effectiveFrom > today) {
      errors.push(`${d.id}: marked current but only effective from ${d.effectiveFrom}`);
    }
    const seen = new Set();
    for (const it of d.items || []) {
      const k = `${it.no}-${it.sub || 0}`;
      if (seen.has(k)) errors.push(`${d.id}: duplicate ${it.label}`);
      seen.add(k);
      if (!String(it.text || '').trim()) errors.push(`${d.id} ${it.label}: empty text`);
    }
    total += (d.items || []).length;
  }
  if (c.totalArticles !== total) errors.push(`totalArticles ${c.totalArticles} != counted ${total}`);
  if (c.docCount !== ids.size) errors.push(`docCount ${c.docCount} != ${ids.size}`);
  return errors;
}

if (!OPTIONAL_SOURCE || !fs.existsSync(OPTIONAL_SOURCE)) {
  if (fs.existsSync(OUT_FILE)) {
    const sizeKb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
    const corpus = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    const errors = validateCorpus(corpus);
    if (errors.length) {
      console.error(`[build-laws-data] Bundled corpus failed validation:\n  ${errors.slice(0, 20).join('\n  ')}`);
      process.exit(1);
    }
    console.log(
      `[build-laws-data] Using bundled public/data/laws-offline.json (${sizeKb} KB, ${corpus.docCount} docs, ${corpus.totalArticles} articles, data as of ${corpus.dataAsOf || corpus.generatedAt})`
    );
    writeManifest(corpus);
    process.exit(0);
  }
  console.error('[build-laws-data] Missing public/data/laws-offline.json.');
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(OPTIONAL_SOURCE, 'utf8'));
const civilArticles = (raw.articles || []).map((a) => ({
  no: a.articleNo,
  label: a.articleLabel,
  book: a.bookTitle || '',
  chapter: a.chapterTitle || '',
  section: a.sectionTitle || '',
  summary: a.summaryTitle || '',
  text: a.fullText || '',
  proviso: Boolean(a.hasProviso),
  defaultRule: Boolean(a.isDefaultRule),
  litTips: (a.autoLitigationTips || []).slice(0, 3),
  nonLitTips: (a.autoNonLitigationTips || []).slice(0, 3),
  interpRefs: (a.judicialInterpRefs || []).slice(0, 6).map((r) => ({
    docTitle: r.shortTitle || r.docTitle || '',
    label: r.articleLabel || '',
    snippet: r.snippet || r.content || '',
  })),
}));

const companionDocs = (raw.companionDocs || []).map((doc) => ({
  id: doc.docId,
  kind: doc.groupKind || doc.category || 'interp',
  shortTitle: doc.shortTitle || '',
  fullTitle: doc.fullTitle || doc.shortTitle || '',
  docNo: doc.docNo || '',
  count: doc.itemCount || (doc.items ? doc.items.length : 0),
  items: (doc.items || []).map((it) => ({
    no: it.itemNo,
    label: it.articleLabel || `第${it.itemNo}条`,
    section: it.sectionTitle || '',
    text: it.content || '',
    linkedCivil: it.linkedArticles || [],
  })),
}));

const DATA_AS_OF = String(raw.dataAsOf || raw.updatedAt || '2026-11-24').slice(0, 10);
const BUILT_AT = DATA_AS_OF;

const payload = {
  dataAsOf: DATA_AS_OF,
  builtAt: BUILT_AT,
  generatedAt: DATA_AS_OF,
  civilCount: civilArticles.length,
  docCount: companionDocs.length,
  totalArticles:
    civilArticles.length + companionDocs.reduce((acc, d) => acc + d.items.length, 0),
  civilArticles,
  companionDocs,
};

fs.writeFileSync(OUT_FILE, JSON.stringify(payload));
writeManifest(payload);
console.log(`[build-laws-data] Rebuilt laws-offline.json (${payload.totalArticles} articles)`);
