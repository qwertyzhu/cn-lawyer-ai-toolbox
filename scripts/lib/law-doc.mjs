// Turns the paragraphs of an official text (web page or a DOCX saved from flk) into a corpus document.
import { ARTICLE_RE, checkItems, parseArticles, parseEnumerated, preamble } from './law-text.mjs';

// Lines that mark the end of the text on publisher pages (share bars, editor credits, related links).
const PAGE_END_RE =
  /^(?:责\s*任\s*编\s*辑|编\s*辑\s*[：:]|责\s*编\s*[：:]|【?\s*打印|关闭窗口|分享到|扫一扫|版权所有|上一篇|下一篇|相关(?:新闻|链接|文章|稿件)|网站地图|主办单位|ICP备|来源\s*[：:]|【我要纠错】|【字体|附件下载)/;

const ANNEX_RE = /^附\s*(?:录|件|表)\s*[一二三四五六七八九十\d]*\s*[：:]?/;

/** Paragraphs from the title block through the last article, without page chrome. */
export function bodyParagraphs(paras) {
  const first = paras.findIndex((l) => ARTICLE_RE.test(l));
  if (first < 0) return paras;
  let end = paras.findIndex((l, i) => i > first && PAGE_END_RE.test(l));
  if (end < 0) end = paras.length;
  // After the last article only full sentences belong to it; the first fragment (a menu, a footer link)
  // is where the page chrome starts.
  let last = first;
  for (let i = first; i < end; i++) if (ARTICLE_RE.test(paras[i])) last = i;
  // An annex (附录/附件/附表) after the last article is part of the text; keep it up to the page footer.
  let i = last + 1;
  while (i < end && !ANNEX_RE.test(paras[i]) && /[。；：:;）)」”]$/.test(paras[i])) i++;
  if (i < end && ANNEX_RE.test(paras[i])) {
    // Inside the annex only its title (the line after 附录) and numbered or punctuated lines belong to it.
    let j = i + 2;
    while (j < end && (/[。；：:;）)」”]$/.test(paras[j]) || /^(?:[一二三四五六七八九十]+、|[（(][一二三四五六七八九十\d]+[）)]|\d+[.、．])/.test(paras[j]))) j++;
    return paras.slice(0, j);
  }
  for (let i = last + 1; i < end; i++) {
    if (!/[。；：:;）)」”]$/.test(paras[i])) {
      end = i;
      break;
    }
  }
  return paras.slice(0, end);
}

const DOC_NO_RE = /(?:法释|高检发释字|法发|高检发|国令第|主席令第|中华人民共和国主席令（?第)[〔[（(]?\d*[〕\]）)]?\d*号?|(?:法释|法发|高检发释字)〔\d{4}〕\d+号|第\d+号令/;
const CN_DATE_RE = /(\d{4})年(\d{1,2})月(\d{1,2})日/;

function isoDate(m) {
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

/**
 * Builds a corpus document for `src` from the paragraphs of its official text. Throws when the text does
 * not carry the edition the source list expects (`src.edition`), so an older page is never stored as the
 * current version.
 */
export function buildDoc(src, paras, { sourceUrl, provenance, today }) {
  const body = bodyParagraphs(paras);
  const head = preamble(body).join(' ');
  // Older pages on npc.gov.cn carry no revision note above 第一条, so the marker may sit in the closing article.
  if (src.edition && !body.join('').replace(/\s/g, '').includes(src.edition.replace(/\s/g, ''))) {
    throw new Error(`${src.id}: text does not show the expected edition "${src.edition}"`);
  }
  const items = src.parse === 'enumerated' ? parseEnumerated(body) : parseArticles(body);
  checkItems(items, src.id);
  if (src.minArticles && items.length < src.minArticles) {
    throw new Error(`${src.id}: only ${items.length} articles parsed, expected at least ${src.minArticles}`);
  }
  const docNo = src.docNo || ((head.match(/(?:法释|高检发释字|法发|高检发)〔\d{4}〕\d+号/) || head.match(DOC_NO_RE) || [])[0] ?? '');
  const effectiveFrom =
    src.effectiveFrom || isoDate(head.match(new RegExp(`自${CN_DATE_RE.source}起施行`))) || '';
  const status = src.status || (effectiveFrom && effectiveFrom > today ? 'pending' : 'current');
  return {
    id: src.id,
    kind: src.kind,
    shortTitle: src.shortTitle,
    fullTitle: src.fullTitle || src.shortTitle,
    docNo,
    status,
    promulgatedAt: src.promulgatedAt || '',
    effectiveFrom,
    sourceUrl,
    aliases: src.aliases || [],
    ...(src.note ? { note: src.note } : {}),
    provenance,
    count: items.length,
    items,
  };
}

const plain = (s) => (s || '').replace(/[\s《》〈〉<>()（）]/g, '').replace(/^中华人民共和国/, '');

/** Picks the list entry a file belongs to: id prefix in the file name, else the longest matching title. */
export function matchSource(fileName, paras, list) {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  const byId = list.find((s) => base === s.id || base.startsWith(`${s.id}_`) || base.startsWith(`${s.id}-`));
  if (byId) return byId;
  const title = plain(`${base} ${preamble(paras).slice(0, 6).join('')}`);
  const hits = list
    .filter((s) => s.publisher === 'flk')
    .map((s) => ({ s, len: Math.max(...[s.fullTitle, s.shortTitle].filter(Boolean).map((t) => (title.includes(plain(t)) ? plain(t).length : 0))) }))
    .filter((h) => h.len > 0)
    .sort((a, b) => b.len - a.len);
  const tied = hits.filter((h) => h.len === hits[0]?.len);
  // Two editions of one law share a title (商标法 2019 / 2026): guessing would overwrite the wrong one.
  if (tied.length > 1) {
    throw new Error(`标题同时匹配 ${tied.map((h) => h.s.id).join('、')}，请把文件改名为对应的 <id>.docx 或用 --as 指定`);
  }
  return hits[0]?.s || null;
}
