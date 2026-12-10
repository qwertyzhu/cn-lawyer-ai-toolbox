import React, { useEffect, useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useToolbox } from '../context/ToolboxContext';
import { checkCitations, type CitationState } from '../lib/citationCheck';
import {
  buildStatuteItemsFromCorpus,
  getCachedLawCorpus,
  loadLawCorpus,
  type LawsCorpusPayload,
} from '../lib/lawCorpus';

const TONE: Record<CitationState, string> = {
  verified: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  flagged: 'border-amber-300 bg-amber-50 text-amber-900',
  uncollected: 'border-slate-200 bg-slate-50 text-slate-600',
  missing_article: 'border-red-300 bg-red-50 text-red-800',
};
const MARK: Record<CitationState, string> = { verified: '✓', flagged: '!', uncollected: '?', missing_article: '✗' };

/** Checks every statute an AI answer cites against the offline corpus. */
export const CitationCheckPanel: React.FC<{ content: string }> = ({ content }) => {
  const { openLawsSearch } = useToolbox();
  const [corpus, setCorpus] = useState<LawsCorpusPayload | null>(getCachedLawCorpus);

  useEffect(() => {
    if (corpus) return;
    let cancelled = false;
    loadLawCorpus(import.meta.env.BASE_URL)
      .then((data) => !cancelled && setCorpus(data))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [corpus]);

  const items = useMemo(() => (corpus ? buildStatuteItemsFromCorpus(corpus) : []), [corpus]);
  const checks = useMemo(() => (items.length ? checkCitations(content, items) : []), [content, items]);
  if (checks.length === 0) return null;

  const bad = checks.filter((c) => c.state === 'missing_article').length;
  const warn = checks.filter((c) => c.state === 'flagged' || c.state === 'uncollected').length;

  return (
    <div className="mt-3 rounded-lg border border-[#EAE2D0] bg-[#FBFAF7] p-2.5" data-testid="citation-check">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold text-[#11151C]">
        <ShieldCheck className="h-3.5 w-3.5 text-[#B89254]" />
        引用条文核验（离线库）：{checks.length} 处
        {bad > 0 && <span className="text-red-700">· {bad} 处条号不存在</span>}
        {warn > 0 && <span className="text-amber-800">· {warn} 处需人工核对</span>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {checks.map((c) => (
          <button
            key={c.query}
            type="button"
            title={c.detail}
            onClick={() => openLawsSearch(c.query, 'statutes')}
            className={`rounded-full border px-2 py-0.5 text-[11px] hover:opacity-80 ${TONE[c.state]}`}
          >
            {MARK[c.state]} {c.raw}
          </button>
        ))}
      </div>
      {bad > 0 && (
        <p className="mt-1.5 text-[11px] leading-4 text-red-700">
          标 ✗ 的条文在离线库对应法规中不存在，可能是 AI 编造或条号错误，引用前务必核对原文。
        </p>
      )}
    </div>
  );
};
