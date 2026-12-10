import type { LawsCorpusPayload } from './lawCorpus';

/** Written next to laws-offline.json at build time; lets the app check a downloaded corpus before using it. */
export interface LawsManifest {
  schema: 1;
  dataAsOf: string;
  sha256: string;
  bytes: number;
  docCount: number;
  totalArticles: number;
}

export type CorpusSource =
  /** Matches the published manifest (hash and structure checked). */
  | 'latest'
  /** The newest corpus failed to download or failed its checks; the last verified copy stays in use. */
  | 'fallback'
  /** Manifest unreachable (offline); the last verified copy is in use. */
  | 'offline'
  /** No manifest and no verified copy (dev server, first offline visit): structure-checked only. */
  | 'unverified';

export interface CorpusLoadResult {
  corpus: LawsCorpusPayload;
  source: CorpusSource;
  sha256?: string;
  error?: string;
}

export interface StoredCorpus {
  bytes: ArrayBuffer;
  sha256: string;
}

export interface CorpusLoaderDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  sha256: (bytes: ArrayBuffer) => Promise<string>;
  readVerified: () => Promise<StoredCorpus | null>;
  writeVerified: (stored: StoredCorpus) => Promise<void>;
}

const STATUSES = new Set(['current', 'pending', 'amended', 'repealed']);

export function parseLawsManifest(raw: unknown): LawsManifest | null {
  const m = raw as Partial<LawsManifest> | null;
  if (!m || m.schema !== 1) return null;
  if (typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256)) return null;
  if (typeof m.bytes !== 'number' || typeof m.docCount !== 'number' || typeof m.totalArticles !== 'number') return null;
  if (typeof m.dataAsOf !== 'string') return null;
  return m as LawsManifest;
}

/** Structural checks on a parsed corpus; returns the first problem found, or null. */
export function corpusProblem(raw: unknown, manifest?: LawsManifest | null): string | null {
  const c = raw as Partial<LawsCorpusPayload> | null;
  if (!c || !Array.isArray(c.civilArticles) || !Array.isArray(c.companionDocs)) return '法规包结构不完整';
  if (c.civilArticles.length !== 1260) return `民法典条文数异常（${c.civilArticles.length}）`;
  let total = c.civilArticles.length;
  const ids = new Set<string>();
  for (const d of c.companionDocs) {
    if (!d || typeof d.id !== 'string' || ids.has(d.id)) return `文件编号异常（${d?.id}）`;
    ids.add(d.id);
    if (d.status && !STATUSES.has(d.status)) return `${d.id} 状态异常`;
    if (!Array.isArray(d.items) || d.items.length === 0) return `${d.id} 没有条文`;
    if (d.items.some((it) => !it || typeof it.text !== 'string' || !it.text.trim())) return `${d.id} 有空条文`;
    total += d.items.length;
  }
  if (c.docCount !== ids.size) return '文件数与目录不符';
  if (c.totalArticles !== total) return '条文总数与目录不符';
  if (manifest && (manifest.docCount !== c.docCount || manifest.totalArticles !== c.totalArticles)) {
    return '法规包与版本清单不符';
  }
  return null;
}

function decode(bytes: ArrayBuffer): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * Loads the offline corpus, preferring the published version but only after its hash and structure check
 * out; anything that fails keeps the last verified copy in use.
 */
export async function loadVerifiedCorpus(baseUrl: string, deps: CorpusLoaderDeps): Promise<CorpusLoadResult> {
  const corpusUrl = `${baseUrl}data/laws-offline.json`;
  let manifest: LawsManifest | null = null;
  let manifestError = '';
  try {
    const r = await deps.fetch(`${baseUrl}data/laws-manifest.json`, { cache: 'no-store' });
    if (r.ok) {
      try {
        manifest = parseLawsManifest(await r.json());
      } catch {
        manifest = null;
      }
      if (!manifest) manifestError = '版本清单格式异常';
    }
  } catch {
    manifest = null;
  }

  let stored: StoredCorpus | null = null;
  let storedCorpus: LawsCorpusPayload | null = null;
  try {
    stored = await deps.readVerified();
    if (stored && (await deps.sha256(stored.bytes)) === stored.sha256) {
      const parsed = decode(stored.bytes);
      if (!corpusProblem(parsed)) storedCorpus = parsed as LawsCorpusPayload;
    }
  } catch {
    storedCorpus = null;
  }

  if (manifest) {
    if (storedCorpus && stored?.sha256 === manifest.sha256) {
      const problem =
        stored.bytes.byteLength !== manifest.bytes ? '版本清单与法规包大小不一致' : corpusProblem(storedCorpus, manifest);
      if (problem) return { corpus: storedCorpus, source: 'fallback', sha256: stored.sha256, error: problem };
      return { corpus: storedCorpus, source: 'latest', sha256: manifest.sha256 };
    }
    let error = '';
    // The plain URL is usually already in the offline cache; the versioned URL bypasses a stale cached copy.
    for (const url of [corpusUrl, `${corpusUrl}?v=${manifest.sha256.slice(0, 16)}`]) {
      try {
        const r = await deps.fetch(url, url === corpusUrl ? undefined : { cache: 'no-store' });
        if (!r.ok) throw new Error(`下载失败（HTTP ${r.status}）`);
        const bytes = await r.arrayBuffer();
        if (bytes.byteLength !== manifest.bytes) throw new Error('完整性校验未通过（大小与版本清单不一致）');
        if ((await deps.sha256(bytes)) !== manifest.sha256) throw new Error('完整性校验未通过（内容与版本清单不一致）');
        const parsed = decode(bytes);
        const problem = corpusProblem(parsed, manifest);
        if (problem) throw new Error(problem);
        try {
          await deps.writeVerified({ bytes, sha256: manifest.sha256 });
        } catch {
          // storage full or unavailable: still use the verified download for this session
        }
        return { corpus: parsed as LawsCorpusPayload, source: 'latest', sha256: manifest.sha256 };
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    if (storedCorpus) return { corpus: storedCorpus, source: 'fallback', sha256: stored?.sha256, error };
    throw new Error(error || '法规包下载失败');
  }

  if (storedCorpus && manifestError) return { corpus: storedCorpus, source: 'fallback', sha256: stored?.sha256, error: manifestError };
  if (storedCorpus) return { corpus: storedCorpus, source: 'offline', sha256: stored?.sha256 };
  const r = await deps.fetch(corpusUrl);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const parsed = decode(await r.arrayBuffer());
  const problem = corpusProblem(parsed);
  if (problem) throw new Error(problem);
  return { corpus: parsed as LawsCorpusPayload, source: 'unverified' };
}

/** Days since the corpus data date, in China time; null when the date is missing or malformed. */
export function corpusAgeDays(dataAsOf: string | undefined, todayIso?: string): number | null {
  if (!dataAsOf || !/^\d{4}-\d{2}-\d{2}$/.test(dataAsOf)) return null;
  const today = todayIso || new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  return Math.round((Date.parse(today) - Date.parse(dataAsOf)) / 86400000);
}

/** The weekly sync normally keeps the corpus within a few weeks; past this the app warns. */
export const CORPUS_STALE_AFTER_DAYS = 60;
