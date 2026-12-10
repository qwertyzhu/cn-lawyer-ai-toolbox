import React, { useEffect, useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useToolbox } from '../context/ToolboxContext';
import { checkCitations, type CitationState } from '../lib/citationCheck';
import { bookTitle } from '../lib/statuteSearch';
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
/**
 * `inline` shows the matched article in place instead of switching to the statute page, for hosts
 * whose answer would be lost on navigation (the IMA Q&A panel).
 */
export const CitationCheckPanel: React.FC<{ content: string; inline?: boolean }> = ({ content, inline = false }) => {
  const { openLawsSearch } = useToolbox();
  const [openQuery, setOpenQuery] = useState<string | null>(null);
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
            onClick={() =>
              inline ? setOpenQuery((q) => (q === c.query ? null : c.query)) : openLawsSearch(c.query, 'statutes')
            }
            aria-expanded={inline ? openQuery === c.query : undefined}
            className={`rounded-full border px-2 py-0.5 text-[11px] hover:opacity-80 ${TONE[c.state]}`}
          >
            {MARK[c.state]} {c.raw}
          </button>
        ))}
      </div>
      {inline &&
        (() => {
          const c = checks.find((x) => x.query === openQuery);
          if (!c) return null;
          return (
            <div className="mt-2 rounded border border-[#EAE2D0] bg-white p-2 text-[11px] leading-5 text-slate-700">
              <div className="font-semibold text-[#11151C]">{c.detail}</div>
              {c.hit && (
                <p className="mt-1 whitespace-pre-wrap">
                  {bookTitle(c.hit.fullLawTitle)}{c.hit.articleLabel}：{c.hit.text}
                </p>
              )}
            </div>
          );
        })()}
      {bad > 0 && (
        <p className="mt-1.5 text-[11px] leading-4 text-red-700">
          标 ✗ 的条文在离线库对应法规中不存在，可能是 AI 编造或条号错误，引用前务必核对原文。
        </p>
      )}
    </div>
  );
};
