/**
 * Chinese Statute Search Parser & Matcher.
 *
 * Supports natural lawyer queries such as:
 * - "585", "第585条", "第五百八十五条"
 * - "民法典第585条", "《民法典》第 585 条", "民法典 585", "民法典585", "民法典 第五百八十五条"
 * - "民法典 第1165条 第2款" (preserves clauseHint "第2款" and surfaces article-level granularity notice)
 * - Strict non-substitution: NEVER substitutes a base statute (e.g.《公司法》) when the user explicitly
 *   queries an uncollected judicial interpretation or statute (e.g.《公司法解释三》第13条 or《刑法》第264条).
 */

export interface SearchableStatuteItem {
  key: string;
  docId?: string;
  lawTitle: string;
  fullLawTitle: string;
  articleNo: number;
  /** "之一" → 1 for inserted articles such as 刑法第一百三十三条之一 */
  articleSub?: number;
  articleLabel: string;
  breadcrumb: string;
  summary?: string;
  text: string;
  /** Lawyer shorthand for the containing document, e.g. 担保解释 / 新公司法 / 消法 */
  aliases?: string[];
  /** current | pending (not yet in force) | amended | repealed */
  status?: string;
  effectiveFrom?: string;
  promulgatedAt?: string;
}

const CN_DIGIT_VAL: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNIT_VAL: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
};

export function parseChineseArticleNumber(raw: string): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{1,4}$/.test(s)) {
    const n = Number(s);
    return n > 0 ? n : null;
  }
  if (!/^[零〇一二两三四五六七八九十百千]+$/.test(s)) {
    return null;
  }

  let total = 0;
  let currentDigit = 0;
  let hasUnit = false;

  for (const ch of s) {
    if (ch in CN_DIGIT_VAL) {
      currentDigit = CN_DIGIT_VAL[ch];
    } else if (ch in CN_UNIT_VAL) {
      hasUnit = true;
      const unit = CN_UNIT_VAL[ch];
      const mult = currentDigit === 0 && ch === '十' && total === 0 ? 1 : currentDigit;
      total += mult * unit;
      currentDigit = 0;
    }
  }
  total += currentDigit;

  // Handle pure positional Chinese digits like "五八五" -> 585
  if (!hasUnit && s.length >= 2) {
    let posVal = 0;
    for (const ch of s) {
      if (!(ch in CN_DIGIT_VAL)) return null;
      posVal = posVal * 10 + CN_DIGIT_VAL[ch];
    }
    return posVal > 0 ? posVal : null;
  }

  return total > 0 ? total : null;
}

// Fallback synonyms for items that carry no `aliases` metadata.
// Strict: NEVER map "*解释*" or "*规定*" to a bare parent statute without "解释"/"规定"!
const LAW_SYNONYMS: Array<[RegExp, string[]]> = [
  [/^民诉法解释$|^民诉解释$/, ['民事诉讼法', '解释']],
  [/^民诉法$/, ['民事诉讼法']],
  [/^民诉证据|^证据规定$/, ['民事诉讼证据']],
  [/^反法$|^反不正当竞争$/, ['反不正当竞争']],
  [/^建工解释/, ['建设工程', '解释']],
  [/^道交解释$/, ['道路交通事故', '解释']],
  [/^人损解释$|^人身损害赔偿解释$/, ['人身损害', '解释']],
  [/^担保解释$|^担保制度解释$/, ['担保制度', '解释']],
  [/^民间借贷$|^民间借贷解释$/, ['民间借贷']],
  [/^劳动仲裁法$/, ['劳动争议调解仲裁']],
  [/^商标法$/, ['商标']],
  [/^著作权法$|^版权法$/, ['著作权']],
  [/^专利法$/, ['专利']],
  [/^个保法$/, ['个人信息保护']],
  [/^新公司法$|^公司法2023$/, ['公司法']],
  [/^消法$|^消保法$/, ['消费者权益保护法']],
];

const CN_SERIES = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const INTERP_WORD_RE = /解释|规定|批复|纪要/;
/** Words naming a different kind of document than the bare statute (著作权法 ≠ 著作权法实施条例). */
const DOC_KIND_RE = /实施条例|实施细则|实施办法|条例|细则|办法|规定|规则|解释|决定|意见|批复|修正案/;
const SERIES_TOKEN = '[一二三四五六七八九十]|10|[1-9]';

function toCnSeries(tok: string): string {
  return /^\d+$/.test(tok) ? CN_SERIES[Number(tok)] || tok : tok;
}

/**
 * Canonical form for comparing law names: drops 《》/spaces/"中华人民共和国", folds 司法解释→解释 and
 * writes series numbers uniformly, so 解释一 / 解释(一) / 解释（1） / 司法解释（一） all become 解释（一）.
 */
/** Wraps a title in 《》, turning a nested 《X》 into 〈X〉 as citations require. */
export function bookTitle(title: string): string {
  return `《${String(title || '').replace(/《/g, '〈').replace(/》/g, '〉')}》`;
}

export function normalizeLawName(raw: string): string {
  return String(raw || '')
    .replace(/[《》〈〉<>「」『』【】\s·]/g, '')
    .replace(/中华人民共和国/g, '')
    .replace(/司法解释/g, '解释')
    .replace(new RegExp(`[(（](${SERIES_TOKEN})[)）]`, 'g'), (_m, n) => `（${toCnSeries(n)}）`)
    .replace(
      new RegExp(`(解释|规定)(${SERIES_TOKEN})(?![）一二三四五六七八九十0-9])`, 'g'),
      (_m, w, n) => `${w}（${toCnSeries(n)}）`
    );
}

function seriesOf(normalized: string): string {
  const m = normalized.match(/（([一二三四五六七八九十]+)）/);
  return m ? m[1] : '';
}

interface LawNameProfile {
  names: string[];
  isInterp: boolean;
  hay: string;
}

const profileCache = new Map<string, LawNameProfile>();

function profileOf(item: SearchableStatuteItem): LawNameProfile {
  const cacheKey = `${item.lawTitle}\u0000${item.fullLawTitle}\u0000${(item.aliases || []).join('|')}`;
  let p = profileCache.get(cacheKey);
  if (!p) {
    const official = [item.lawTitle, item.fullLawTitle].map(normalizeLawName);
    p = {
      names: [...new Set([...official, ...(item.aliases || []).map(normalizeLawName)])].filter(Boolean),
      isInterp: official.some((n) => INTERP_WORD_RE.test(n)),
      hay: `${item.lawTitle} ${item.fullLawTitle}`,
    };
    profileCache.set(cacheKey, p);
  }
  return p;
}

function revisionMonthOf(name: string): string | null {
  const m = name.match(/((?:19|20)\d{2})年(\d{1,2})月/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}` : null;
}

/** 'exact' = the hint is the document's title or a registered alias; 'fuzzy' = partial name match. */
export function matchLawHintLevel(hint: string, item: SearchableStatuteItem): 'exact' | 'fuzzy' | null {
  const clean = hint.trim();
  if (!clean) return 'fuzzy';
  const nh = normalizeLawName(clean);
  const prof = profileOf(item);
  if (prof.names.includes(nh)) return 'exact';

  // "劳动合同法（2007年版）" asks for one edition: never answer with another edition's text
  const wantedYear = nh.match(/(?:19|20)\d{2}/)?.[0];
  if (
    wantedYear &&
    !prof.names.some((n) => n.includes(wantedYear)) &&
    !(item.effectiveFrom || '').startsWith(wantedYear) &&
    !(item.promulgatedAt || '').startsWith(wantedYear) &&
    !item.breadcrumb.includes(wantedYear)
  ) {
    return null;
  }
  // a revision month is the amendment date, not when it took effect; undated editions are let through
  // and the search adds a notice that the month could not be checked
  const wantedMonth = revisionMonthOf(nh);
  if (wantedMonth && item.promulgatedAt && !item.promulgatedAt.startsWith(wantedMonth)) return null;

  const asksForInterp = INTERP_WORD_RE.test(nh);
  if (asksForInterp && !prof.isInterp) {
    // Prevent silent parent-statute substitution (e.g. "公司法解释三" MUST NOT match bare《公司法》!)
    return null;
  }
  if (!asksForInterp && prof.isInterp && /(法|典|条例|办法)$/.test(nh)) {
    // "民诉法" / "公司法" means the statute itself, never its judicial interpretations
    return null;
  }
  const wantedSeries = seriesOf(nh);
  if (wantedSeries && !prof.names.some((n) => seriesOf(n) === wantedSeries)) return null;

  if (nh.length >= 2 && prof.names.some((n) => n.includes(nh))) return 'fuzzy';
  if (prof.names.some((n) => n.length >= 4 && nh.includes(n) && !DOC_KIND_RE.test(nh.replace(n, '')))) {
    return 'fuzzy';
  }
  if (prof.hay.includes(clean)) return 'fuzzy';
  for (const [re, requiredParts] of LAW_SYNONYMS) {
    if (re.test(nh)) {
      if (!asksForInterp && prof.isInterp) return null;
      return requiredParts.every((part) => prof.hay.includes(part)) ? 'fuzzy' : null;
    }
  }
  return null;
}

export function matchLawHintAgainstItem(hint: string, item: SearchableStatuteItem): boolean {
  return matchLawHintLevel(hint, item) !== null;
}

/** Common lawyer phrasings mapped to the wording statutes actually use. */
const KEYWORD_SYNONYMS: Record<string, string[]> = {
  经济补偿金: ['经济补偿'],
  补偿金: ['经济补偿', '补偿金'],
  解除劳动合同补偿: ['经济补偿'],
  离职补偿: ['经济补偿'],
  n加1: ['额外支付劳动者一个月工资'],
  双倍工资: ['二倍的工资', '二倍工资'],
  二倍工资: ['二倍的工资', '二倍工资'],
  加班费: ['加班费', '延长工作时间'],
  年假: ['年休假'],
  竞业限制: ['竞业限制'],
  违约金调减: ['违约金', '过分高于'],
  定金罚则: ['定金'],
  诉讼时效: ['诉讼时效'],
  精神损失: ['精神损害'],
  精神损失费: ['精神损害'],
  彩礼返还: ['彩礼'],
  夫妻共同债务: ['共同债务'],
  工伤赔偿: ['工伤'],
};

function keywordVariants(kw: string): string[] {
  return KEYWORD_SYNONYMS[kw.toLowerCase()] || KEYWORD_SYNONYMS[kw] || [kw];
}

export interface ParsedStatuteQuery {
  raw: string;
  exactNo: number | null;
  /** 之一 → 1; 0 when the query names a plain article */
  exactSub: number;
  lawHint: string;
  clauseHint: string;
  keywords: string[];
}

const NUM_TOKEN = '[0-9]{1,4}|[零〇一二两三四五六七八九十百千]{1,10}';
const SUB_TOKEN = '之\\s*([一二三四五六七八九十])';

function subNo(tok: string | undefined): number {
  return tok ? parseChineseArticleNumber(tok) || 0 : 0;
}

export function parseStatuteQuery(rawInput: string): ParsedStatuteQuery {
  const cleaned = String(rawInput || '')
    // 〈〉 only marks a title nested in a title: 《关于适用〈民事诉讼法〉的解释》
    .replace(/[〈〉]/g, '')
    // keep series numbers glued to their title: 解释（一） → 解释一 (re-canonicalised by normalizeLawName)
    .replace(new RegExp(`[(（](${SERIES_TOKEN})[)）]`, 'g'), '$1')
    // edition markers stay glued too: 商标法（2026修订·2027年1月1日施行） → 商标法2026
    // a dated revision keeps its month: 民间借贷规定（2020年8月修正） ≠ the December 2020 revision
    .replace(
      /[(（]\s*((?:19|20)\d{2})\s*年?\s*(?:(\d{1,2})\s*月(?:\s*\d{1,2}\s*日)?\s*)?(?:修订|修正|版)[^()（）]*[)）]/g,
      (_m, y: string, mo?: string) => (mo ? `${y}年${Number(mo)}月` : y)
    )
    // a title nested in a title stays one name: 关于适用《民事诉讼法》的解释 (but 依据《民法典》第585条 splits)
    .replace(
      /(?<=(?:适用|执行|实施|贯彻))《([^《》]+)》(?=[\u4e00-\u9fa5]*?(?:解释|规定|决定|批复))/g,
      '$1'
    )
    .replace(/[《》<>「」『』【】()（）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { raw: '', exactNo: null, exactSub: 0, lawHint: '', clauseHint: '', keywords: [] };
  }

  // Extract optional clause/item specifiers ("第2款", "第二款", "第1项") before article parsing
  const clauseParts: string[] = [];
  const withoutClause = cleaned
    .replace(/第\s*([0-9]{1,2}|[零〇一二两三四五六七八九十]{1,4})\s*([款项])/g, (_m, n, u) => {
      clauseParts.push(`第${n}${u}`);
      return ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  const clauseHint = clauseParts.join('');
  const working = withoutClause || cleaned;

  // 1. Pure article number: "585", "第585条", "第五百八十五条", "585条", "第133条之一"
  const pureMatch = working.match(new RegExp(`^第?\\s*(${NUM_TOKEN})\\s*条?(?:${SUB_TOKEN})?$`));
  if (pureMatch) {
    const parsedNo = parseChineseArticleNumber(pureMatch[1]);
    if (parsedNo !== null) {
      return {
        raw: cleaned,
        exactNo: parsedNo,
        exactSub: subNo(pureMatch[2]),
        lawHint: '',
        clauseHint,
        keywords: [],
      };
    }
  }

  // 2. Law prefix + article number (with or without space / 第 / 条):
  //    e.g. "民法典第585条", "民法典 585", "公司法解释三第13条", "民法典 第1165条 第2款", "刑法第133条之一"
  const compoundMatch = working.match(
    new RegExp(
      `^([\\u4e00-\\u9fa5A-Za-z0-9]{2,40}?)\\s*(?:第\\s*(${NUM_TOKEN})\\s*条?|([0-9]{1,4})\\s*条?)(?:${SUB_TOKEN})?$`
    )
  );
  if (compoundMatch) {
    const lawPart = compoundMatch[1].trim();
    const numStr = compoundMatch[2] || compoundMatch[3] || '';
    const parsedNo = parseChineseArticleNumber(numStr);
    if (parsedNo !== null && /[\u4e00-\u9fa5]/.test(lawPart)) {
      return {
        raw: cleaned,
        exactNo: parsedNo,
        exactSub: subNo(compoundMatch[4]),
        lawHint: lawPart,
        clauseHint,
        keywords: [],
      };
    }
  }

  // 3. Multi-token query that may include an article token alongside law/topic keywords
  const tokens = working.split(/\s+/).filter(Boolean);
  let exactNo: number | null = null;
  let exactSub = 0;
  let extractedLawHint = '';
  const remaining: string[] = [];

  for (const tok of tokens) {
    const subCompound = tok.match(
      new RegExp(`^([\\u4e00-\\u9fa5A-Za-z0-9]{2,40}?)第(${NUM_TOKEN})条?(?:${SUB_TOKEN})?$`)
    );
    if (subCompound && exactNo === null && /[\u4e00-\u9fa5]/.test(subCompound[1])) {
      const n = parseChineseArticleNumber(subCompound[2]);
      if (n !== null) {
        exactNo = n;
        exactSub = subNo(subCompound[3]);
        extractedLawHint = subCompound[1];
        continue;
      }
    }
    const artTok = tok.match(new RegExp(`^第?(${NUM_TOKEN})条(?:${SUB_TOKEN})?$`));
    if (artTok && exactNo === null) {
      const n = parseChineseArticleNumber(artTok[1]);
      if (n !== null) {
        exactNo = n;
        exactSub = subNo(artTok[2]);
        continue;
      }
    }
    if (/^\d{1,4}$/.test(tok) && exactNo === null && tokens.length >= 2) {
      exactNo = Number(tok);
      continue;
    }
    remaining.push(tok);
  }

  if (
    !extractedLawHint &&
    exactNo !== null &&
    remaining.length === 1 &&
    /(?:法|典|条例|(?:解释|规定)[一二三四五六七八九十1-9]?|办法|纪要|修正案[一二三四五六七八九十]*)$/.test(
      remaining[0]
    )
  ) {
    extractedLawHint = remaining[0];
    remaining.length = 0;
  }

  // a dated title among keywords names the edition: 民间借贷规定2020年8月 利率
  const datedTitle = extractedLawHint
    ? -1
    : remaining.findIndex((t) =>
        /(?:法|典|条例|(?:解释|规定)[一二三四五六七八九十1-9]?|办法)(?:19|20)\d{2}(?:年\d{1,2}月)?$/.test(t)
      );
  if (datedTitle >= 0 && remaining.length >= 2) extractedLawHint = remaining.splice(datedTitle, 1)[0];

  return {
    raw: cleaned,
    exactNo,
    exactSub,
    lawHint: extractedLawHint,
    clauseHint,
    keywords: remaining,
  };
}

export interface DetailedStatuteSearchResult<T extends SearchableStatuteItem> {
  parsed: ParsedStatuteQuery;
  hits: T[];
  uncollectedLawNotice: string;
  clauseNotice: string;
  /** Set when a not-yet-effective revision of the requested law was held back in favour of the current text. */
  versionNotice: string;
  /** Collected documents whose names resemble an uncollected law hint. */
  suggestions: string[];
}

const isPending = (x: SearchableStatuteItem) => x.status === 'pending';

/**
 * Drops whole documents replaced by a newer edition now in force (same title, another docId with
 * current text). Articles flagged by an amendment inside the current edition are kept.
 */
export function dropSupersededEditions<T extends Pick<SearchableStatuteItem, 'docId' | 'fullLawTitle' | 'status'>>(
  pool: T[]
): T[] {
  const currentDocsByTitle = new Map<string, Set<string | undefined>>();
  for (const y of pool) {
    if (y.status !== 'current') continue;
    if (!currentDocsByTitle.has(y.fullLawTitle)) currentDocsByTitle.set(y.fullLawTitle, new Set());
    currentDocsByTitle.get(y.fullLawTitle)!.add(y.docId);
  }
  return pool.filter((x) => {
    if (x.status !== 'amended') return true;
    const docs = currentDocsByTitle.get(x.fullLawTitle);
    return !docs || ![...docs].some((id) => id !== x.docId);
  });
}

function articleLabelOf(parsed: ParsedStatuteQuery): string {
  return `第${parsed.exactNo}条${parsed.exactSub ? `之${CN_SERIES[parsed.exactSub] || parsed.exactSub}` : ''}`;
}

function suggestSimilarLaws<T extends SearchableStatuteItem>(entries: T[], hint: string): string[] {
  const core = normalizeLawName(hint)
    .replace(/（[^）]*）/g, '')
    .replace(/(实施条例|条例|解释|规定|办法|法)$/, '')
    .replace(/(解释|规定)$/, '');
  if (core.length < 2) return [];
  const out: string[] = [];
  for (const x of entries) {
    if (out.includes(x.lawTitle) || isPending(x)) continue;
    if (profileOf(x).names.some((n) => n.includes(core))) out.push(x.lawTitle);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Narrows entries to the document(s) a law hint names. Exact title/alias matches win over partial
 * matches (劳动合同法 ≠ 劳动合同法实施条例), and a not-yet-effective revision is only returned when it
 * is the only match (e.g. the user typed 新商标法).
 */
function scopeByLawHint<T extends SearchableStatuteItem>(
  entries: T[],
  hint: string
): { scoped: T[]; heldBackPending: T | null } {
  const levelByLaw = new Map<string, 'exact' | 'fuzzy' | null>();
  const levelOf = (x: T) => {
    const k = `${x.lawTitle}\u0000${x.fullLawTitle}`;
    if (!levelByLaw.has(k)) levelByLaw.set(k, matchLawHintLevel(hint, x));
    return levelByLaw.get(k)!;
  };
  let scoped = entries.filter((x) => levelOf(x) !== null);
  if (scoped.some((x) => levelOf(x) === 'exact')) scoped = scoped.filter((x) => levelOf(x) === 'exact');
  let heldBackPending: T | null = null;
  if (scoped.some((x) => !isPending(x))) {
    heldBackPending = scoped.find(isPending) || null;
    scoped = scoped.filter((x) => !isPending(x));
  }
  const withoutSuperseded = dropSupersededEditions(scoped);
  if (withoutSuperseded.length > 0) scoped = withoutSuperseded;
  return { scoped, heldBackPending };
}

export function searchStatuteEntriesDetailed<T extends SearchableStatuteItem>(
  scopedEntries: T[],
  rawQuery: string,
  limit = 50
): DetailedStatuteSearchResult<T> {
  const parsed = parseStatuteQuery(rawQuery);
  const empty = { uncollectedLawNotice: '', clauseNotice: '', versionNotice: '', suggestions: [] as string[] };
  if (!parsed.raw) {
    return { parsed, hits: scopedEntries.filter((x) => !isPending(x)).slice(0, limit), ...empty };
  }

  let pool: T[];
  let versionNotice = '';
  if (parsed.lawHint) {
    const { scoped, heldBackPending } = scopeByLawHint(scopedEntries, parsed.lawHint);
    if (scoped.length === 0) {
      return {
        parsed,
        hits: [],
        ...empty,
        uncollectedLawNotice: `离线法规库暂未收录《${parsed.lawHint}》，系统已拒绝使用同名母法或其他条文静默替代；请切换上方「IMA案例法规库」或前往国家法律法规数据库（flk.npc.gov.cn）核对权威现行原文。`,
        suggestions: suggestSimilarLaws(scopedEntries, parsed.lawHint),
      };
    }
    pool = scoped;
    const month = revisionMonthOf(normalizeLawName(parsed.lawHint));
    const undated = month ? scoped.find((x) => !x.promulgatedAt) : undefined;
    if (undated) {
      const [y, mo] = month!.split('-');
      versionNotice = `离线库所收${bookTitle(undated.lawTitle)}${undated.breadcrumb.split(' · ')[0] ? `（${undated.breadcrumb.split(' · ')[0]}）` : ''}未记录发布日期，无法核对是否为${y}年${Number(mo)}月的版本，条文序号可能不同；请核对文号或前往官方数据库确认。`;
    }
    if (heldBackPending) {
      const altName = heldBackPending.aliases?.[0] || heldBackPending.lawTitle;
      const art = parsed.exactNo !== null ? articleLabelOf(parsed) : '';
      const when = heldBackPending.effectiveFrom ? `将于 ${heldBackPending.effectiveFrom} 起施行` : '尚未施行';
      const sameNo = (x: T) => x.articleNo === parsed.exactNo && (x.articleSub || 0) === parsed.exactSub;
      const currentHasArticle = parsed.exactNo === null || scoped.some(sameNo);
      const pendingHasArticle = scopedEntries.some((x) => x.docId === heldBackPending.docId && sameNo(x));
      if (currentHasArticle) {
        versionNotice = `已显示现行有效文本。${bookTitle(heldBackPending.lawTitle)}${when}，条文序号可能已调整；如需对照新法，请检索「${altName}${art}」。`;
      } else if (pendingHasArticle) {
        versionNotice = `未找到现行有效文本${art}。${bookTitle(heldBackPending.lawTitle)}${when}，其中有${art}；如需查看，请检索「${altName}${art}」。`;
      }
    }
  } else {
    const inForce = scopedEntries.filter((x) => !isPending(x));
    // "商标法2019 侵权" names a replaced edition on purpose: keep it in the pool
    const namesOldEdition = parsed.keywords.some(
      (kw) => /(?:19|20)\d{2}/.test(kw) && inForce.some((x) => x.status === 'amended' && matchLawHintLevel(kw, x) === 'exact')
    );
    pool = namesOldEdition ? inForce : dropSupersededEditions(inForce);
  }

  if (parsed.exactNo !== null && parsed.keywords.length === 0) {
    const byNo = pool
      .filter((x) => x.articleNo === parsed.exactNo && (x.articleSub || 0) === parsed.exactSub)
      .sort((a, b) => {
        if (parsed.lawHint) {
          const aExact = a.lawTitle === parsed.lawHint ? -1 : 0;
          const bExact = b.lawTitle === parsed.lawHint ? -1 : 0;
          if (aExact !== bExact) return aExact - bExact;
        }
        return a.lawTitle === '民法典' ? -1 : b.lawTitle === '民法典' ? 1 : 0;
      })
      .slice(0, limit);

    const clauseNotice =
      parsed.clauseHint && byNo.length > 0
        ? `离线法规库按“条”粒度索引，已定位至${articleLabelOf(parsed)}全文，请人工核对正文中「${parsed.clauseHint}」对应段落。`
        : '';

    return { parsed, hits: byNo, ...empty, clauseNotice, versionNotice };
  }

  const variants = parsed.keywords.map(keywordVariants);
  const scored: Array<{ item: T; score: number }> = [];
  for (const item of pool) {
    if (parsed.exactNo !== null && item.articleNo !== parsed.exactNo) continue;

    const text = item.text.replace(/[〈〉]/g, '');
    const summary = (item.summary || '').replace(/[〈〉]/g, '');
    const hay = `${item.lawTitle} ${item.fullLawTitle} ${item.articleLabel} 第${item.articleNo}条 ${summary} ${text}`;
    const allMatch = variants.every(
      (alts, i) => alts.some((kw) => hay.includes(kw)) || matchLawHintAgainstItem(parsed.keywords[i], item)
    );
    if (!allMatch) continue;

    let score = 0;
    if (parsed.exactNo !== null && item.articleNo === parsed.exactNo) score += 60;
    if (summary && variants.some((alts) => alts.some((kw) => summary.includes(kw)))) score += 30;
    if (parsed.keywords.some((kw) => item.lawTitle.includes(kw))) score += 25;
    for (const alts of variants) {
      for (const kw of alts) score += Math.min(text.split(kw).length - 1, 5) * 4;
    }
    if (item.lawTitle === '民法典') score += 5;
    scored.push({ item, score });
    if (scored.length >= 600) break;
  }

  const hits = scored
    .sort((a, b) => b.score - a.score || a.item.articleNo - b.item.articleNo)
    .slice(0, limit)
    .map((x) => x.item);

  const clauseNotice =
    parsed.clauseHint && hits.length > 0
      ? `离线法规库按“条”粒度索引，已定位对应法条全文，请人工核对正文中「${parsed.clauseHint}」对应段落。`
      : '';

  return { parsed, hits, ...empty, clauseNotice, versionNotice };
}

export function searchStatuteEntries<T extends SearchableStatuteItem>(
  scopedEntries: T[],
  rawQuery: string,
  limit = 50
): T[] {
  return searchStatuteEntriesDetailed(scopedEntries, rawQuery, limit).hits;
}

export interface GlobalQueryRouteHint {
  parsed: ParsedStatuteQuery;
  isArticleLookup: boolean;
  statuteQuery: string;
  displayTargetLabel: string;
}

/**
 * Shared parser for HomeTab & CommandSearchModal (⌘K) so "585", "民法典第585条",
 * "民法典 第1165条 第2款", and "公司法解释三第13条" route identically to the local offline statute corpus.
 */
export function classifyGlobalStatuteQuery(rawInput: string): GlobalQueryRouteHint {
  const parsed = parseStatuteQuery(rawInput);
  if (!parsed.raw) {
    return {
      parsed,
      isArticleLookup: false,
      statuteQuery: '',
      displayTargetLabel: '',
    };
  }

  if (parsed.exactNo !== null) {
    const lawPrefix = parsed.lawHint || parsed.keywords[0] || '';
    const clauseSuffix = parsed.clauseHint ? ` ${parsed.clauseHint}` : '';
    const art = articleLabelOf(parsed);
    const canonical = lawPrefix ? `${lawPrefix}${art}${clauseSuffix}` : `${art}${clauseSuffix}`;
    const label = lawPrefix
      ? `《${lawPrefix}》${art}${parsed.clauseHint || ''}`
      : `${art}${parsed.clauseHint || ''}（优先《民法典》及常用单行法）`;
    return {
      parsed,
      isArticleLookup: true,
      statuteQuery: canonical,
      displayTargetLabel: label,
    };
  }

  return {
    parsed,
    isArticleLookup: false,
    statuteQuery: parsed.raw,
    displayTargetLabel: parsed.raw,
  };
}
