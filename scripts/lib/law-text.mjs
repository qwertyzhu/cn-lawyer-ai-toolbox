// Shared text handling for the law-corpus maintainer scripts: DOCX/HTML → paragraphs → numbered articles,
// structural checks, and the enrich pass that links interpretation articles back to the Civil Code.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = path.resolve(SCRIPTS_DIR, '..');
export const CORPUS_FILE = path.join(ROOT, 'public', 'data', 'laws-offline.json');
export const SOURCES_FILE = path.join(SCRIPTS_DIR, 'law-sources.json');
export const FLK = 'https://flk.npc.gov.cn';
/** Publishers the weekly job may read automatically. flk.npc.gov.cn is deliberately absent. */
export const AUTO_HOSTS = ['www.court.gov.cn', 'ipc.court.gov.cn', 'www.npc.gov.cn', 'npc.gov.cn', 'www.gov.cn'];
export const USER_AGENT = 'cn-lawyer-ai-toolbox-law-sync/1.0 (+https://github.com/qwertyzhu/cn-lawyer-ai-toolbox)';

export function loadSources() {
  return JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8')).sources;
}

export function unzipEntry(buf, name) {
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

export function docxParagraphs(buf) {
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
export function cnToInt(s) {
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

export const NUM = '[零〇一二两三四五六七八九十百千]+';
export const ARTICLE_RE = new RegExp(`^第\\s*(${NUM})\\s*条(?:之(${NUM}))?\\s*`);
const HEADING_RE = new RegExp(`^第${NUM}[编分章节]\\s`);

const ENUM_RE = new RegExp(`^(${NUM})、\\s*`);

export function parseEnumerated(paras) {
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
  let annex = false;
  for (const line of paras) {
    // An annex (附录/附件/附表) after the last article belongs to it; its numbered lines are not headings.
    if (current && /^附\s*(?:录|件|表)/.test(line)) annex = true;
    if (annex) {
      current.text += `\n${line}`;
      continue;
    }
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

// Applies scripts/law-metadata.json (aliases / status / provenance for documents that were not fetched by
// this script) and drops the empty interpRefs placeholders on Civil Code articles; the app derives
// Civil Code -> interpretation links from each companion item's linkedCivil list.
const CIVIL_CITE_RE = new RegExp(`民法典》?((?:第${NUM}条(?:第${NUM}[款项])?[、，,和及与]?)+)`, 'g');

export function enrich(corpus, meta = JSON.parse(fs.readFileSync(path.join(SCRIPTS_DIR, 'law-metadata.json'), 'utf8'))) {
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


const ENTITIES = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', hellip: '…', middot: '·' };

/** Visible paragraphs of an HTML page (scripts, styles and tags dropped, block ends become breaks). */
export function htmlParagraphs(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, '')
    .replace(/<br\s*\/?>|<\/(?:p|div|h\d|li|tr|td|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .split('\n')
    .map((l) => l.replace(/[\u00a0\u3000\s]+/g, ' ').trim())
    .filter(Boolean);
}

/** Decodes a fetched page, honouring a GBK/GB2312 charset declaration. */
export function decodeHtml(buf, contentType = '') {
  const head = buf.subarray(0, 2048).toString('latin1');
  const charset = (contentType.match(/charset=([\w-]+)/i) || head.match(/charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
  return new TextDecoder(/gb/i.test(charset) ? 'gbk' : 'utf-8').decode(buf);
}

/** Throws on the structural problems that would make a parsed text unsafe to store. */
export function checkItems(items, label) {
  if (items.length === 0) throw new Error(`${label}: no articles parsed`);
  const seen = new Set();
  for (const it of items) {
    const k = `${it.no}-${it.sub || 0}`;
    if (seen.has(k)) throw new Error(`${label}: duplicate article ${it.label}`);
    if (!it.text.trim()) throw new Error(`${label}: empty article ${it.label}`);
    seen.add(k);
  }
  // Articles are numbered 1..n; a gap means the page was cut off or the parser missed a heading style.
  const mains = items.filter((it) => !it.sub).map((it) => it.no);
  for (let i = 0; i < mains.length; i++) {
    if (mains[i] !== i + 1) throw new Error(`${label}: article numbers jump at ${mains[i - 1] ?? 0} → ${mains[i]}`);
  }
}

/** Header lines from 第一条 back: the title, the 通过/修正 history and the 文号 above the first article. */
export function preamble(paras) {
  const first = paras.findIndex((l) => ARTICLE_RE.test(l));
  return first < 0 ? [] : paras.slice(Math.max(0, first - 40), first);
}

/** Article-level comparison between a stored document and a freshly parsed one. */
export function diffItems(oldItems = [], newItems = []) {
  const key = (it) => `${it.no}-${it.sub || 0}`;
  const norm = (t) => t.replace(/\s+/g, '');
  const before = new Map(oldItems.map((it) => [key(it), it]));
  const after = new Map(newItems.map((it) => [key(it), it]));
  const added = [...after.keys()].filter((k) => !before.has(k)).map((k) => after.get(k).label);
  const removed = [...before.keys()].filter((k) => !after.has(k)).map((k) => before.get(k).label);
  const changed = [...after.keys()]
    .filter((k) => before.has(k) && norm(before.get(k).text) !== norm(after.get(k).text))
    .map((k) => after.get(k).label);
  return { added, removed, changed, same: added.length + removed.length + changed.length === 0 };
}

export function formatDiff(d) {
  if (d.same) return '条文无变化';
  const part = (name, list) => (list.length ? `${name} ${list.length} 条（${list.slice(0, 8).join('、')}${list.length > 8 ? '…' : ''}）` : '');
  return [part('新增', d.added), part('删除', d.removed), part('改动', d.changed)].filter(Boolean).join('；');
}

const editionKey = (d) => [d.docNo || '', d.effectiveFrom || '', d.promulgatedAt || ''].join('|');
const editionYear = (d) => (d.effectiveFrom || d.promulgatedAt || '').slice(0, 4) || 'old';
const versionAliases = (d, year) => [...new Set([...(d.aliases || []).filter((a) => /\d/.test(a)), `${d.shortTitle}${year}`])];

/**
 * Puts documents into the corpus by id, recounts and enriches; returns the corpus.
 * A newer edition never overwrites the old text: a future one is stored next to it as `<id>_<year>`
 * (pending, rolled over by the app on its effective date); one already in force takes the id and the
 * old text stays as `<id>_<year>` marked amended.
 */
export function mergeDocs(corpus, docs) {
  const docsList = corpus.companionDocs;
  const indexOf = (id) => docsList.findIndex((d) => d.id === id);
  const put = (doc) => {
    const i = indexOf(doc.id);
    if (i >= 0) docsList[i] = doc;
    else docsList.push(doc);
  };
  for (const doc of docs) {
    const i = indexOf(doc.id);
    const old = i >= 0 ? docsList[i] : null;
    const newEdition =
      old?.items?.length && editionKey(old) !== editionKey(doc) && (doc.effectiveFrom || '') > (old.effectiveFrom || '');
    if (!newEdition) {
      put(doc);
      continue;
    }
    const year = editionYear(doc);
    if (doc.status === 'pending') {
      put({ ...doc, id: `${doc.id}_${year}`, aliases: versionAliases(doc, year) });
      continue;
    }
    const staged = indexOf(`${doc.id}_${year}`);
    if (staged >= 0 && editionKey(docsList[staged]) === editionKey(doc)) docsList.splice(staged, 1);
    const oldYear = editionYear(old);
    docsList[indexOf(doc.id)] = doc;
    put({ ...old, id: `${old.id}_${oldYear}`, status: 'amended', aliases: versionAliases(old, oldYear) });
  }
  enrich(corpus);
  return corpus;
}

export function readCorpus() {
  return JSON.parse(fs.readFileSync(CORPUS_FILE, 'utf8'));
}

export function writeCorpus(corpus, dataAsOf) {
  corpus.dataAsOf = dataAsOf;
  corpus.generatedAt = dataAsOf;
  fs.writeFileSync(CORPUS_FILE, JSON.stringify(corpus));
}

export function todayInChina() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
