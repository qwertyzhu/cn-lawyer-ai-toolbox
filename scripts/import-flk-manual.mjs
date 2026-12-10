// Manual flk step. flk.npc.gov.cn sits behind a bot check, so nothing here contacts it: a person opens each
// law on flk in their own browser, saves the Word file the site offers ("下载" → docx) into a local folder,
// and this script imports those files, records the file, its hash and the date, and shows what changed.
//
// Usage: node scripts/import-flk-manual.mjs [--dir law-imports] [--write] [--as id file.docx]
//   File names may start with the list id (e.g. law_lawyers.docx); otherwise the law title inside the
//   file (or the name flk gives it) is matched against the source list.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildDoc, matchSource } from './lib/law-doc.mjs';
import {
  FLK,
  ROOT,
  diffItems,
  docxParagraphs,
  formatDiff,
  loadSources,
  mergeDocs,
  readCorpus,
  todayInChina,
  writeCorpus,
} from './lib/law-text.mjs';
import { recordChecks } from './lib/review-log.mjs';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const dir = path.resolve(ROOT, arg('--dir') || 'law-imports');
const write = process.argv.includes('--write');
const today = todayInChina();
const sources = loadSources();
const corpus = readCorpus();
const stored = new Map(corpus.companionDocs.map((d) => [d.id, d]));

const forced = arg('--as');
const files = forced
  ? [path.resolve(process.argv[process.argv.indexOf('--as') + 2])]
  : fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => /\.docx$/i.test(f)).map((f) => path.join(dir, f))
    : [];
if (files.length === 0) {
  console.error(`[import-flk-manual] no .docx files in ${path.relative(ROOT, dir) || dir}`);
  process.exit(1);
}

const updates = [];
const checks = {};
let failed = 0;
for (const file of files) {
  const name = path.basename(file);
  try {
    const buf = fs.readFileSync(file);
    const paras = docxParagraphs(buf);
    const src = forced ? sources.find((s) => s.id === forced) : matchSource(name, paras, sources);
    if (!src) throw new Error('not on the source list (rename the file to <id>.docx or use --as)');
    const sourceUrl = src.flk ? `${FLK}/detail?id=${src.flk}` : src.url || FLK;
    const doc = buildDoc(src, paras, {
      sourceUrl,
      today,
      provenance: {
        method: 'manual-flk',
        file: name,
        importedAt: today,
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      },
    });
    const old = stored.get(src.id);
    console.log(`${name} → ${src.id}（${src.shortTitle}）：${old ? formatDiff(diffItems(old.items, doc.items)) : `新收录 ${doc.count} 条`}`);
    updates.push(doc);
    checks[src.id] = { checkedAt: today, method: 'manual-flk', file: name };
  } catch (err) {
    console.error(`${name}: FAILED ${err.message}`);
    failed++;
  }
}

if (failed) {
  console.error(`[import-flk-manual] ${failed} file(s) failed; nothing written.`);
  process.exit(1);
}
if (write) {
  mergeDocs(corpus, updates);
  writeCorpus(corpus, today);
  recordChecks(checks);
  console.log(`[import-flk-manual] ${updates.length} document(s) written; run npm run build:data to validate.`);
} else {
  console.log('[import-flk-manual] dry run; add --write to store these texts.');
}
