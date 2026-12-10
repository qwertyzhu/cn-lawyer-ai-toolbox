import { bookTitle, matchLawHintLevel, searchStatuteEntriesDetailed, type SearchableStatuteItem } from './statuteSearch.ts';

export type CitationState = 'verified' | 'flagged' | 'missing_article' | 'uncollected';

export interface CitationCheck<T extends SearchableStatuteItem> {
  /** The citation as written in the text, e.g. 《劳动合同法》第四十七条 */
  raw: string;
  /** Normalised lookup query, e.g. 劳动合同法第四十七条 */
  query: string;
  state: CitationState;
  hit?: T;
  detail: string;
}

const NUM = '[零〇一二两三四五六七八九十百千\\d]+';
const BOOK_CITE_RE = new RegExp(`《([^》]{2,40})》\\s*第\\s*(${NUM})\\s*条(?:之(${NUM}))?`, 'g');
export type CitedSegment = string | { text: string; query: string };

/** Splits text into plain runs and 《X》第N条 citations, so a basis line can link each one to the statute. */
export function splitBookCitations(text: string): CitedSegment[] {
  const out: CitedSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(BOOK_CITE_RE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push({ text: m[0], query: `${m[1].trim()}第${m[2]}条${m[3] ? `之${m[3]}` : ''}` });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const BARE_CITE_RE = new RegExp(
  `([\\u4e00-\\u9fa5（）()一二三四五六七八九十]{1,30}?(?:法典|法|条例|解释（[一二三四五六七八九十]+）|解释[一二三四五六七八九十]*|规定|办法))\\s*第\\s*(${NUM})\\s*条(?:之(${NUM}))?`,
  'g'
);
const LEAD_WORDS_RE = /^(?:根据|依据|依照|按照|参照|适用|违反|结合|对照|符合|见|即|及|和|与|或|以及|并|且|、|，|的)+/;
const BACK_REFERENCE_RE = /^(?:同法|该法|本法|上述法|前述法|该条例|本条例|本解释|该解释|本规定|该规定|(?:该|上述|前述|相关)?司法解释)$/;

/**
 * Finds statute citations in AI output and checks each against the offline corpus, so a fabricated
 * article number or an uncollected law is flagged before the text is relied on.
 */
export function checkCitations<T extends SearchableStatuteItem>(text: string, items: T[], limit = 30): CitationCheck<T>[] {
  const out: CitationCheck<T>[] = [];
  const seen = new Set<string>();
  const covered: Array<[number, number]> = [];
  const docReps: T[] = [];
  const repKeys = new Set<string>();
  for (const it of items) {
    const k = it.docId || it.lawTitle;
    if (!repKeys.has(k)) {
      repKeys.add(k);
      docReps.push(it);
    }
  }

  const push = (raw: string, law: string, no: string, sub: string | undefined, oldEdition = false) => {
    const article = `第${no}条${sub ? `之${sub}` : ''}`;
    const query = `${law}${article}`;
    if (seen.has(query) || out.length >= limit) return;
    seen.add(query);
    if (oldEdition) {
      out.push({ raw, query, state: 'uncollected', detail: `引用的是修订前的旧版《${law}》，离线库按现行版收录，无法核对，请核实旧版原文` });
      return;
    }
    const res = searchStatuteEntriesDetailed(items, query, 1);
    const hit = res.hits[0];
    // only an exact title/alias match counts: 《合同法》 must not be checked against 劳动合同法
    // an edition marker (劳动合同法2012年12月) is checked by the search itself; the name must still be exact
    const baseName = res.parsed.lawHint.replace(/(?:19|20)\d{2}(?:年\d{1,2}月)?$/, '');
    if (
      hit &&
      matchLawHintLevel(res.parsed.lawHint, hit) !== 'exact' &&
      (baseName === res.parsed.lawHint || matchLawHintLevel(baseName, hit) !== 'exact')
    ) {
      out.push({
        raw,
        query,
        state: 'uncollected',
        detail: `离线库未收录《${law}》（仅近似匹配到${bookTitle(hit.lawTitle)}，不作核验），请到国家法律法规数据库核实`,
      });
      return;
    }
    // 《劳动合同法（2013年修正）》: the cited revision year must be the year that edition was adopted,
    // not merely the year it took effect
    const citedYear = baseName !== res.parsed.lawHint ? res.parsed.lawHint.match(/(?:19|20)\d{2}/)?.[0] : undefined;
    if (hit && citedYear && hit.promulgatedAt && !hit.promulgatedAt.startsWith(citedYear)) {
      out.push({
        raw,
        query,
        state: 'flagged',
        hit,
        detail: `引用的修订年份为 ${citedYear} 年，但离线库中该版本于 ${hit.promulgatedAt} 通过（${hit.effectiveFrom || '施行日期未记录'} 施行），请核对版本表述`,
      });
      return;
    }
    if (hit) {
      const flagged = hit.status === 'pending' || hit.status === 'amended' || hit.status === 'repealed';
      out.push({
        raw,
        query,
        state: flagged ? 'flagged' : 'verified',
        hit,
        detail: flagged
          ? `离线库中该条为「${hit.status === 'pending' ? '尚未施行' : hit.status === 'amended' ? '已被修改' : '已废止'}」版本，请核对时效`
          : `已与离线库${bookTitle(hit.lawTitle)}${hit.articleLabel}核对条号`,
      });
    } else if (res.uncollectedLawNotice) {
      out.push({ raw, query, state: 'uncollected', detail: `离线库未收录《${law}》，无法核对，请到国家法律法规数据库核实` });
    } else {
      out.push({
        raw,
        query,
        state: 'missing_article',
        detail: res.versionNotice || `离线库收录了该法，但没有${article}：条号可能有误或为 AI 编造`,
      });
    }
  };

  for (const m of text.matchAll(BOOK_CITE_RE)) {
    covered.push([m.index!, m.index! + m[0].length]);
    push(m[0], m[1].trim(), m[2], m[3]);
  }

  for (const m of text.matchAll(BARE_CITE_RE)) {
    const start = m.index!;
    if (covered.some(([a, b]) => start < b && start + m[0].length > a)) continue;
    // （司法解释第31条）: drop text before an opening bracket that is never closed, keep 解释（一）
    const name = m[1].replace(/^.*[（(](?=[^（()）]*$)/, '').replace(LEAD_WORDS_RE, '');
    if (name.length < 2 || BACK_REFERENCE_RE.test(name)) continue;
    // "公司违反了劳动合同法" → the longest suffix that is a collected document's title or alias
    let law = '';
    let prefix = '';
    for (let i = 0; i <= name.length - 2 && !law; i++) {
      const cand = name.slice(i);
      if (docReps.some((r) => matchLawHintLevel(cand, r) === 'exact')) {
        law = cand;
        prefix = name.slice(0, i);
      }
    }
    if (!law) law = name.replace(/^.*[了的在将按是对向由被为]/, '');
    // 某某法的司法解释 keeps its name; 法院认为该法 is a back-reference and is skipped
    if (law === '司法解释' && name.endsWith('的司法解释')) law = name;
    else if (BACK_REFERENCE_RE.test(law)) continue;
    if (law.length < 2) continue;
    // 旧公司法 / 原合同法 cite a replaced edition, which the current text cannot verify
    const oldEdition = /[旧原老]$/.test(prefix);
    const rawStart = m[0].indexOf(law) - (oldEdition ? 1 : 0);
    push(m[0].slice(Math.max(0, rawStart)), law, m[2], m[3], oldEdition);
  }
  return out;
}
