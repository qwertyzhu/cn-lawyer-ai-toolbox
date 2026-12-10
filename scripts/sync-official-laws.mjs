// Weekly sync: re-reads every list entry whose text is published by court.gov.cn, npc.gov.cn or gov.cn,
// stores any new or changed edition next to the old one, and lists new publications that may belong on
// the list. flk.npc.gov.cn is never fetched here (it is behind a bot check); see import-flk-manual.mjs.
//
// Usage: node scripts/sync-official-laws.mjs [--only id1,id2] [--write] [--report file.md] [--no-discover]
import fs from 'node:fs';
import crypto from 'node:crypto';
import { buildDoc } from './lib/law-doc.mjs';
import {
  AUTO_HOSTS,
  USER_AGENT,
  decodeHtml,
  diffItems,
  formatDiff,
  htmlParagraphs,
  loadSources,
  mergeDocs,
  readCorpus,
  todayInChina,
  writeCorpus,
} from './lib/law-text.mjs';

const REQUEST_GAP_MS = 2000;

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
const write = process.argv.includes('--write');
const reportFile = arg('--report');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRequest = 0;
async function get(url) {
  const host = new URL(url).hostname;
  if (!AUTO_HOSTS.includes(host)) throw new Error(`${host} is not an automatic source`);
  const wait = lastRequest + REQUEST_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequest = Date.now();
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return decodeHtml(buf, res.headers.get('content-type') || '');
}

const today = todayInChina();
const sources = loadSources();
const corpus = readCorpus();
const stored = new Map(corpus.companionDocs.map((d) => [d.id, d]));
const rows = [];
const updates = [];

for (const src of sources.filter((s) => s.publisher === 'auto' && (!only || only.has(s.id)))) {
  try {
    // Text fetched without TLS could be altered in transit and would look like an ordinary amendment.
    if (!src.url.startsWith('https://')) throw new Error('正文只经 HTTPS 读取；请改为 flk 人工导入');
    const html = await get(src.url);
    const doc = buildDoc(src, htmlParagraphs(html), {
      sourceUrl: src.url,
      today,
      provenance: { method: 'auto', fetchedAt: today, sha256: crypto.createHash('sha256').update(html).digest('hex') },
    });
    const old = stored.get(src.id);
    const d = diffItems(old?.items, doc.items);
    const metaChanged = old && (old.docNo !== doc.docNo || old.effectiveFrom !== doc.effectiveFrom || old.status !== doc.status);
    if (!old) {
      rows.push(`| ${src.shortTitle} | 新收录 | ${doc.count} 条，${doc.docNo || '无文号'}，${doc.effectiveFrom || '施行日期未注明'} 起施行 |`);
      updates.push(doc);
    } else if (metaChanged && (doc.effectiveFrom || '') > (old.effectiveFrom || '') && old.docNo + old.effectiveFrom !== doc.docNo + doc.effectiveFrom) {
      const when = doc.status === 'pending' ? `${doc.effectiveFrom} 起施行，届时自动切换` : '已施行，旧版标为已被修改';
      rows.push(`| ${src.shortTitle} | 新版本，旧版保留 | ${doc.docNo || '无文号'}，${when}；${formatDiff(d)} |`);
      updates.push({ ...doc, provenance: { ...doc.provenance, previousSha256: old.provenance?.sha256 } });
    } else if (!d.same || metaChanged) {
      rows.push(`| ${src.shortTitle} | 有变化 | ${formatDiff(d)}${metaChanged ? '；文号/施行日期/状态变化' : ''} |`);
      updates.push({ ...doc, provenance: { ...doc.provenance, previousSha256: old.provenance?.sha256 } });
    } else {
      rows.push(`| ${src.shortTitle} | 无变化 | ${doc.count} 条 |`);
    }
  } catch (err) {
    rows.push(`| ${src.shortTitle} | 失败，保留原文本 | ${String(err.message).replace(/\|/g, '/')} |`);
  }
}

// New publications on the two list pages that most often carry new interpretations and laws.
const discovered = [];
if (!process.argv.includes('--no-discover') && !only) {
  const known = sources.flatMap((s) => [s.fullTitle, s.shortTitle]).filter(Boolean);
  const since = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  try {
    const html = await get('https://www.court.gov.cn/fabu/gengduo/16.html');
    for (const m of html.matchAll(/<a title="([^"]*)"[^>]*href="(\/fabu\/xiangqing\/\d+\.html)"[\s\S]*?<i class="date">([^<]*)<\/i>/g)) {
      const title = m[1].replace(/&amp;nbsp;|\s+/g, '');
      if (m[3] >= since && !known.some((k) => title.includes(k))) discovered.push(`- ${m[3]} ${title} https://www.court.gov.cn${m[2]}`);
    }
  } catch (err) {
    discovered.push(`- 最高法司法解释栏目读取失败：${err.message}`);
  }
  try {
    // npc.gov.cn only answers over plain HTTP: its listing is a signal that a new law is out, never a text source.
    const html = await get('http://www.npc.gov.cn/c2/c12435/c12488/');
    for (const m of html.matchAll(/href="\.\.\/\.\.\/(c30834\/\d+\/t(\d{4})(\d{2})(\d{2})_\d+\.html)"[^>]*>([^<]+)/g)) {
      const date = `${m[2]}-${m[3]}-${m[4]}`;
      if (date >= since && !/草案|说明|报告|汇报|主席令/.test(m[5]) && !known.some((k) => m[5].includes(k))) discovered.push(`- ${date} ${m[5].trim()} http://www.npc.gov.cn/c2/${m[1]}`);
    }
  } catch (err) {
    discovered.push(`- 人大网法律文件栏目读取失败：${err.message}`);
  }
}

const report = [
  `## 官方来源自动同步（${today}）`,
  '',
  '| 文件 | 结果 | 说明 |',
  '|---|---|---|',
  ...rows,
  '',
  `### 近 45 天新发布、尚未在收录清单里的文件`,
  '',
  ...(discovered.length ? discovered : ['- 无']),
  '',
].join('\n');

if (write) {
  if (updates.length) {
    mergeDocs(corpus, updates);
    writeCorpus(corpus, today);
  }
}
if (reportFile) fs.writeFileSync(reportFile, report);
console.log(report);
console.log(`[sync-official-laws] ${updates.length} document(s) ${write ? 'written' : 'would change (dry run)'}`);
