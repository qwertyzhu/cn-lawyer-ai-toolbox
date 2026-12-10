// Maintainer tool: pulls authoritative texts from 国家法律法规数据库 (flk.npc.gov.cn) for every entry in
// scripts/flk-sources.json and merges them into public/data/laws-offline.json.
// Usage: node scripts/fetch-flk-laws.mjs [--only id1,id2] [--enrich-only]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'public', 'data', 'laws-offline.json');
const SOURCES = JSON.parse(fs.readFileSync(path.join(__dirname, 'flk-sources.json'), 'utf8'));
const FLK = 'https://flk.npc.gov.cn';
const HEADERS = { 'User-Agent': 'Mozilla/5.0', Referer: `${FLK}/` };
const STATUS_BY_SXX = { 1: 'repealed', 2: 'amended', 3: 'current', 4: 'pending' };

const onlyArg = process.argv.indexOf('--only');
const only = onlyArg > 0 ? new Set(process.argv[onlyArg + 1].split(',')) : null;

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const body = await res.json();
  if (body.code !== 200) throw new Error(`${url} -> ${body.msg}`);
  return body.data;
}

function unzipEntry(buf, name) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const entryName = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (entryName === name) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.subarray(start, start + compSize);
      return method === 0 ? data : zlib.inflateRawSync(data);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`${name} missing in docx`);
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function docxParagraphs(buf) {
  const xml = unzipEntry(buf, 'word/document.xml').toString('utf8');
  const paras = [];
  for (const m of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const text = [...m[0].matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)]
      .map((t) => (t[1] === undefined ? ' ' : decodeXml(t[1])))
      .join('')
      .replace(/[\u00a0\u3000\s]+/g, ' ')
      .trim();
    if (text) paras.push(text);
  }
  return paras;
}

const CN = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT = { 十: 10, 百: 100, 千: 1000 };
function cnToInt(s) {
  let total = 0;
  let cur = 0;
  for (const ch of s) {
    if (ch in CN) cur = CN[ch];
    else if (ch in UNIT) {
      total += (cur || (ch === '十' && total === 0 ? 1 : cur)) * UNIT[ch];
      cur = 0;
    }
  }
  return total + cur;
}

const NUM = '[零〇一二两三四五六七八九十百千]+';
const ARTICLE_RE = new RegExp(`^第\\s*(${NUM})\\s*条(?:之(${NUM}))?\\s*`);
const HEADING_RE = new RegExp(`^第${NUM}[编分章节]\\s`);

const ENUM_RE = new RegExp(`^(${NUM})、\\s*`);

function parseEnumerated(paras) {
  const items = [];
  let current = null;
  for (const line of paras) {
    const m = line.match(ENUM_RE);
    if (m) {
      current = { no: cnToInt(m[1]), label: `${m[1]}、`, section: '', text: line.slice(m[0].length).trim(), linkedCivil: [] };
      items.push(current);
    } else if (current) {
      current.text += `\n${line}`;
    }
  }
  return items;
}

export function parseArticles(paras) {
  const items = [];
  let part = '';
  let chapter = '';
  let section = '';
  let current = null;
  for (const line of paras) {
    const art = line.match(ARTICLE_RE);
    if (art) {
      const no = cnToInt(art[1]);
      const sub = art[2] ? cnToInt(art[2]) : 0;
      current = {
        no,
        ...(sub ? { sub } : {}),
        label: `第${art[1]}条${art[2] ? `之${art[2]}` : ''}`,
        section: [part, chapter, section].filter(Boolean).join(' · '),
        text: line.slice(art[0].length).trim(),
        linkedCivil: [],
      };
      items.push(current);
      continue;
    }
    if (HEADING_RE.test(line) || /^[一二三四五六七八九十]+、\S{2,30}$/.test(line)) {
      if (/^第.+编/.test(line)) {
        part = line;
        chapter = '';
        section = '';
      } else if (/^第.+节/.test(line)) section = line;
      else {
        chapter = line;
        section = '';
      }
      current = null;
      continue;
    }
    if (current && !/^附[：:件]|^附则$/.test(line)) {
      current.text += `\n${line}`;
    }
  }
  return items;
}

async function fetchDoc(src) {
  const detail = await getJson(`${FLK}/law-search/search/flfgDetails?bbbs=${src.bbbs}`);
  const dl = await getJson(`${FLK}/law-search/download/pc?bbbs=${src.bbbs}&format=docx`);
  const res = await fetch(dl.url, { headers: HEADERS });
  if (!res.ok) throw new Error(`docx download HTTP ${res.status}`);
  const paras = docxParagraphs(Buffer.from(await res.arrayBuffer()));
  const items = src.parse === 'enumerated' ? parseEnumerated(paras) : parseArticles(paras);
  if (items.length === 0) throw new Error('no articles parsed');
  const seen = new Set();
  for (const it of items) {
    const k = `${it.no}-${it.sub || 0}`;
    if (seen.has(k)) throw new Error(`duplicate article ${it.label}`);
    seen.add(k);
  }
  const docNoMatch = paras.slice(0, 12).join(' ').match(/(法释|高检发释字|法发)〔\d{4}〕\d+号/);
  const status = STATUS_BY_SXX[detail.sxx] || 'current';
  return {
    id: src.id,
    kind: src.kind,
    shortTitle: src.shortTitle,
    fullTitle: detail.title,
    docNo: src.docNo || (docNoMatch ? docNoMatch[0] : ''),
    status,
    promulgatedAt: detail.gbrq || '',
    effectiveFrom: detail.sxrq || '',
    sourceUrl: `${FLK}/detail?id=${src.bbbs}`,
    aliases: src.aliases || [],
    ...(src.note ? { note: src.note } : {}),
    count: items.length,
    items,
  };
}

// Applies scripts/law-metadata.json (aliases / status / provenance for documents that were not fetched by
// this script) and drops the empty interpRefs placeholders on Civil Code articles; the app derives
// Civil Code -> interpretation links from each companion item's linkedCivil list.
const CIVIL_CITE_RE = new RegExp(`民法典》?((?:第${NUM}条(?:第${NUM}[款项])?[、，,和及与]?)+)`, 'g');

function enrich(corpus) {
  const meta = JSON.parse(fs.readFileSync(path.join(__dirname, 'law-metadata.json'), 'utf8'));
  for (const doc of corpus.companionDocs) {
    const m = meta[doc.id];
    if (m) {
      const { bbbs, ...rest } = m;
      Object.assign(doc, rest);
      if (bbbs) doc.sourceUrl = `${FLK}/detail?id=${bbbs}`;
    }
    // Any "民法典第X条" cited in an interpretation's text links that article back to the Civil Code card.
    for (const it of doc.items) {
      const linked = new Set(it.linkedCivil || []);
      for (const m of it.text.matchAll(CIVIL_CITE_RE)) {
        for (const n of m[1].replace(new RegExp(`第${NUM}[款项]`, 'g'), '').split(/[、，,和及与]|第|条/).filter(Boolean)) {
          const no = cnToInt(n.trim());
          if (no >= 1 && no <= 1260) linked.add(no);
        }
      }
      it.linkedCivil = [...linked].sort((a, b) => a - b);
    }
    doc.status = doc.status || 'current';
    doc.aliases = doc.aliases || [];
    doc.count = doc.items.length;
  }
  // An amendment collected next to an older consolidated text flags every article it rewrites.
  for (const amend of corpus.companionDocs.filter((d) => d.amends)) {
    const target = corpus.companionDocs.find((d) => d.id === amend.amends);
    if (!target) throw new Error(`${amend.id} amends unknown doc ${amend.amends}`);
    const prefix = target.shortTitle.replace(/^中华人民共和国/, '');
    const re = new RegExp(`^(?:将|在)${prefix}第(${NUM})条`);
    for (const it of amend.items) {
      const m = it.text.match(re);
      const art = m && target.items.find((x) => x.no === cnToInt(m[1]) && !x.sub);
      if (!art) continue;
      art.status = 'amended';
      art.note = `本条已被《${amend.fullTitle || amend.shortTitle}》第${it.label.replace(/、$/, '')}条修改（${amend.effectiveFrom} 起施行），以下为修改前文本。修改内容：${it.text}`;
    }
  }
  for (const a of corpus.civilArticles) {
    // "…"-cut prefixes of the article text are not summaries; the card already shows the full text
    if (a.summary && /…$/.test(a.summary) && a.text.startsWith(a.summary.slice(0, -1))) delete a.summary;
    if (Array.isArray(a.interpRefs)) {
      a.interpRefs = a.interpRefs.filter((r) => (r.docTitle || '').trim() || (r.snippet || '').trim());
      if (a.interpRefs.length === 0) delete a.interpRefs;
    }
  }
  corpus.docCount = corpus.companionDocs.length;
  corpus.totalArticles =
    corpus.civilArticles.length + corpus.companionDocs.reduce((acc, d) => acc + d.items.length, 0);
}

const corpus = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
const byId = new Map(corpus.companionDocs.map((d, i) => [d.id, i]));
let failed = 0;
if (!process.argv.includes('--enrich-only')) {
  for (const src of SOURCES) {
    if (only && !only.has(src.id)) continue;
    try {
      const doc = await fetchDoc(src);
      if (byId.has(src.id)) corpus.companionDocs[byId.get(src.id)] = doc;
      else {
        byId.set(src.id, corpus.companionDocs.length);
        corpus.companionDocs.push(doc);
      }
      console.log(`[fetch-flk-laws] ${src.id}: ${doc.fullTitle} (${doc.status}, ${doc.items.length} articles)`);
    } catch (err) {
      console.error(`[fetch-flk-laws] ${src.id} FAILED: ${err.message}`);
      failed++;
    }
  }
  const today = new Date().toISOString().slice(0, 10);
  corpus.dataAsOf = today;
  corpus.generatedAt = today;
}
if (failed) {
  console.error(`[fetch-flk-laws] ${failed} source(s) failed; ${path.relative(ROOT, OUT_FILE)} left untouched.`);
  process.exit(1);
}
enrich(corpus);
fs.writeFileSync(OUT_FILE, JSON.stringify(corpus));
console.log(`[fetch-flk-laws] ${corpus.docCount} documents, ${corpus.totalArticles} articles`);
