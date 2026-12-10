import type { SearchableStatuteItem } from './statuteSearch';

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

export function buildStatuteItemsFromCorpus(corpus: LawsCorpusPayload): UnifiedLawHit[] {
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
    for (const it of doc.items) {
      list.push({
        key: it.sub ? `${doc.id}:${it.no}-${it.sub}` : `${doc.id}:${it.no}`,
        docId: doc.id,
        lawTitle: doc.shortTitle,
        fullLawTitle: doc.fullTitle || doc.shortTitle,
        aliases: doc.aliases,
        status: doc.status || 'current',
        effectiveFrom: doc.effectiveFrom,
        articleNo: it.no,
        articleSub: it.sub,
        articleLabel: it.label,
        breadcrumb: [doc.docNo, it.section].filter(Boolean).join(' · '),
        text: it.text,
        sourceUrl: doc.sourceUrl || FLK_HOME,
        note: doc.note,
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
