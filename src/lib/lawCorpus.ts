import type { SearchableStatuteItem } from './statuteSearch';
import { loadVerifiedCorpus, type CorpusLoadResult, type CorpusLoaderDeps } from './corpusUpdate.ts';

export type LawDocStatus = 'current' | 'pending' | 'amended' | 'repealed';

export interface InterpRef {
  docTitle: string;
  label: string;
  snippet: string;
}

export interface CivilArticleItem {
  no: number;
  label: string;
  book: string;
  chapter: string;
  section: string;
  summary: string;
  text: string;
  proviso?: boolean;
  defaultRule?: boolean;
  litTips?: string[];
  nonLitTips?: string[];
  interpRefs?: InterpRef[];
}

export interface CompanionDocItem {
  id: string;
  kind: string;
  shortTitle: string;
  fullTitle: string;
  docNo: string;
  count: number;
  status?: LawDocStatus;
  promulgatedAt?: string;
  effectiveFrom?: string;
  sourceUrl?: string;
  aliases?: string[];
  note?: string;
  items: {
    no: number;
    sub?: number;
    label: string;
    section: string;
    text: string;
    linkedCivil?: number[];
    status?: LawDocStatus;
    note?: string;
  }[];
}

export interface LawsCorpusPayload {
  dataAsOf?: string;
  builtAt?: string;
  generatedAt?: string;
  civilCount: number;
  docCount: number;
  totalArticles: number;
  civilArticles: CivilArticleItem[];
  companionDocs: CompanionDocItem[];
}

export interface UnifiedLawHit extends SearchableStatuteItem {
  docId: string;
  sourceUrl?: string;
  note?: string;
  litTips?: string[];
  nonLitTips?: string[];
  interpRefs?: InterpRef[];
}

export const FLK_HOME = 'https://flk.npc.gov.cn/';

/** Name of the official publisher a document's text was taken from, for "核对原文" links. */
export function sourceLabel(url?: string): string {
  const host = url ? url.replace(/^https?:\/\//, '').split('/')[0] : 'flk.npc.gov.cn';
  if (host === 'flk.npc.gov.cn') return '国家法律法规数据库';
  if (host.endsWith('court.gov.cn')) return '最高人民法院网';
  if (host.endsWith('npc.gov.cn')) return '中国人大网';
  if (host.endsWith('gov.cn')) return '中国政府网';
  return '官方发布页面';
}
const MAX_REFS_PER_ARTICLE = 8;

/** Civil Code article no. → interpretation articles whose `linkedCivil` points at it (current docs only). */
export function buildCivilInterpRefs(corpus: LawsCorpusPayload): Map<number, InterpRef[]> {
  const out = new Map<number, InterpRef[]>();
  for (const doc of corpus.companionDocs) {
    if (doc.status === 'pending' || doc.status === 'repealed') continue;
    for (const it of doc.items) {
      if (!Array.isArray(it.linkedCivil) || it.linkedCivil.length === 0) continue;
      const clean = String(it.text || '').replace(/\s+/g, ' ').trim();
      const snippet = clean.length > 180 ? `${clean.slice(0, 180)}…` : clean;
      for (const civilNo of it.linkedCivil) {
        const bucket = out.get(civilNo) || [];
        if (bucket.length < MAX_REFS_PER_ARTICLE) {
          bucket.push({ docTitle: doc.shortTitle, label: it.label, snippet });
          out.set(civilNo, bucket);
        }
      }
    }
  }
  return out;
}

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Status as of `today`: a pending edition whose effective date has arrived becomes current, and the
 * edition it replaces (same official title) becomes amended — the offline pack stays right after rollover.
 */
export function resolveDocStatuses(corpus: LawsCorpusPayload, today = localToday()): Map<string, LawDocStatus> {
  const out = new Map<string, LawDocStatus>();
  const inForceAt = (d: CompanionDocItem) =>
    d.status === 'pending' && d.effectiveFrom && d.effectiveFrom <= today ? 'current' : d.status || 'current';
  for (const d of corpus.companionDocs) out.set(d.id, inForceAt(d));
  for (const d of corpus.companionDocs) {
    if (out.get(d.id) !== 'current') continue;
    const newer = corpus.companionDocs.some(
      (o) =>
        o.id !== d.id &&
        (o.fullTitle || o.shortTitle) === (d.fullTitle || d.shortTitle) &&
        o.status === 'pending' &&
        out.get(o.id) === 'current' &&
        (o.effectiveFrom || '') > (d.effectiveFrom || '')
    );
    if (newer) out.set(d.id, 'amended');
  }
  return out;
}

export function buildStatuteItemsFromCorpus(corpus: LawsCorpusPayload, today = localToday()): UnifiedLawHit[] {
  const statuses = resolveDocStatuses(corpus, today);
  const list: UnifiedLawHit[] = [];
  const linked = buildCivilInterpRefs(corpus);

  for (const a of corpus.civilArticles) {
    const stored = (a.interpRefs || []).filter((r) => (r.docTitle || '').trim() || (r.snippet || '').trim());
    list.push({
      key: `civil:${a.no}`,
      docId: 'civil',
      lawTitle: '民法典',
      fullLawTitle: '中华人民共和国民法典',
      aliases: ['民法典'],
      status: 'current',
      effectiveFrom: '2021-01-01',
      articleNo: a.no,
      articleLabel: a.label,
      breadcrumb: [a.book, a.chapter].filter(Boolean).join(' · '),
      summary: a.summary,
      text: a.text,
      litTips: a.litTips,
      nonLitTips: a.nonLitTips,
      interpRefs: stored.length > 0 ? stored : linked.get(a.no) || [],
      sourceUrl: FLK_HOME,
    });
  }

  for (const doc of corpus.companionDocs) {
    const status = statuses.get(doc.id) || 'current';
    const rolledOver = status !== (doc.status || 'current');
    // after rollover the plain name (商标法) follows the edition in force; the old one keeps its year alias
    const aliases = rolledOver
      ? status === 'amended'
        ? (doc.aliases || []).filter((a) => /\d{4}/.test(a))
        : [
            ...(doc.aliases || []),
            ...corpus.companionDocs
              .filter((o) => o.id !== doc.id && statuses.get(o.id) === 'amended' && o.fullTitle === doc.fullTitle)
              .flatMap((o) => (o.aliases || []).filter((a) => !/\d{4}/.test(a))),
          ]
      : doc.aliases;
    for (const it of doc.items) {
      list.push({
        key: it.sub ? `${doc.id}:${it.no}-${it.sub}` : `${doc.id}:${it.no}`,
        docId: doc.id,
        lawTitle: doc.shortTitle,
        fullLawTitle: doc.fullTitle || doc.shortTitle,
        aliases,
        status: it.status || status,
        effectiveFrom: doc.effectiveFrom,
        promulgatedAt: doc.promulgatedAt,
        articleNo: it.no,
        articleSub: it.sub,
        articleLabel: it.label,
        breadcrumb: [doc.docNo, it.section].filter(Boolean).join(' · '),
        text: it.text,
        sourceUrl: doc.sourceUrl || FLK_HOME,
        note: it.note || doc.note,
      });
    }
  }
  return list;
}

export function lawStatusLabel(status: string | undefined, effectiveFrom?: string): string {
  if (status === 'pending') return effectiveFrom ? `尚未施行 · ${effectiveFrom} 起施行` : '尚未施行';
  if (status === 'repealed') return '已废止';
  if (status === 'amended') return '已被修改';
  return effectiveFrom ? `现行有效 · ${effectiveFrom} 施行` : '现行有效';
}

let corpusCache: LawsCorpusPayload | null = null;
let corpusPromise: Promise<LawsCorpusPayload> | null = null;
let corpusState: Omit<CorpusLoadResult, 'corpus'> | null = null;
const corpusListeners = new Set<(corpus: LawsCorpusPayload) => void>();

export function getCachedLawCorpus(): LawsCorpusPayload | null {
  return corpusCache;
}

/** Where the corpus in use came from and whether it passed the integrity check. */
export function getLawCorpusState(): Omit<CorpusLoadResult, 'corpus'> | null {
  return corpusState;
}

export function onLawCorpusChange(listener: (corpus: LawsCorpusPayload) => void): () => void {
  corpusListeners.add(listener);
  return () => corpusListeners.delete(listener);
}

const VERIFIED_CACHE = 'cn-lawyer-laws-verified';

function browserDeps(baseUrl: string): CorpusLoaderDeps {
  const key = new URL(`${baseUrl}data/laws-offline.json`, location.origin).href;
  const hasCaches = typeof caches !== 'undefined';
  return {
    fetch: (url, init) => fetch(url, init),
    sha256: async (bytes) => {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    },
    readVerified: async () => {
      if (!hasCaches) return null;
      const hit = await (await caches.open(VERIFIED_CACHE)).match(key);
      const sha256 = hit?.headers.get('x-laws-sha256');
      return hit && sha256 ? { bytes: await hit.arrayBuffer(), sha256 } : null;
    },
    writeVerified: async ({ bytes, sha256 }) => {
      if (!hasCaches) return;
      await (await caches.open(VERIFIED_CACHE)).put(
        key,
        new Response(bytes, { headers: { 'content-type': 'application/json', 'x-laws-sha256': sha256 } })
      );
    },
  };
}

function runLoad(baseUrl: string): Promise<LawsCorpusPayload> {
  const canVerify = typeof crypto !== 'undefined' && Boolean(crypto.subtle);
  const load: Promise<CorpusLoadResult> = canVerify
    ? loadVerifiedCorpus(baseUrl, browserDeps(baseUrl))
    : fetch(`${baseUrl}data/laws-offline.json`).then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return { corpus: (await r.json()) as LawsCorpusPayload, source: 'unverified' as const };
      });
  return load.then(({ corpus, ...state }) => {
    const changed = corpusCache !== null && corpusState?.sha256 !== state.sha256;
    corpusCache = corpus;
    corpusState = state;
    if (changed) for (const fn of corpusListeners) fn(corpus);
    return corpus;
  });
}

/** Loads the offline corpus once per page load (verified against the published manifest); a failed load can be retried. */
export function loadLawCorpus(baseUrl: string): Promise<LawsCorpusPayload> {
  if (corpusCache) return Promise.resolve(corpusCache);
  if (!corpusPromise) {
    corpusPromise = runLoad(baseUrl).catch((err) => {
      corpusPromise = null;
      throw err;
    });
  }
  return corpusPromise;
}

/** Re-checks the published corpus; keeps the one in use when the newer one is missing or fails its checks. */
export async function checkLawCorpusUpdate(baseUrl: string): Promise<{ updated: boolean; state: Omit<CorpusLoadResult, 'corpus'> }> {
  const before = corpusState?.sha256;
  try {
    await runLoad(baseUrl);
  } catch (err) {
    if (!corpusCache) throw err;
    corpusState = { ...(corpusState || { source: 'unverified' }), source: 'fallback', error: err instanceof Error ? err.message : String(err) };
  }
  const state = corpusState!;
  return { updated: Boolean(state.sha256 && state.sha256 !== before && state.source === 'latest'), state };
}
