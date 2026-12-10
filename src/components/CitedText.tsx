import React, { useEffect, useState } from 'react';
import { checkCitations, splitBookCitations } from '../lib/citationCheck';
import { buildStatuteItemsFromCorpus, getCachedLawCorpus, loadLawCorpus } from '../lib/lawCorpus';
import { bookTitle } from '../lib/statuteSearch';

type Shown = { query: string; title: string; body: string };

/**
 * Renders a legal-basis line; clicking a 《X》第N条 citation shows that article in place, so the
 * tool stays mounted and its unsaved inputs are kept.
 */
export const CitedText: React.FC<{ text: string }> = ({ text }) => {
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => setShown(null), [text]);

  const toggle = async (query: string, raw: string) => {
    if (shown?.query === query) return setShown(null);
    try {
      const corpus = getCachedLawCorpus() ?? (await loadLawCorpus(import.meta.env.BASE_URL));
      const c = checkCitations(raw, buildStatuteItemsFromCorpus(corpus))[0];
      setShown(
        c?.hit
          ? { query, title: `${bookTitle(c.hit.fullLawTitle)}${c.hit.articleLabel}`, body: c.hit.text }
          : { query, title: raw, body: c?.detail || '离线库未收录该条文，请以官方原文为准。' }
      );
    } catch {
      setShown({ query, title: raw, body: '离线法规库加载失败，请稍后重试。' });
    }
  };

  return (
    <>
      {splitBookCitations(text).map((seg, i) =>
        typeof seg === 'string' ? (
          <React.Fragment key={i}>{seg}</React.Fragment>
        ) : (
          <button
            key={i}
            type="button"
            onClick={() => toggle(seg.query, seg.text)}
            aria-expanded={shown?.query === seg.query}
            title={`查看 ${seg.query} 原文`}
            className="inline font-semibold underline decoration-[#B89254]/60 decoration-dotted underline-offset-4 hover:decoration-solid"
          >
            {seg.text}
          </button>
        )
      )}
      {shown && (
        <span className="mt-1.5 block whitespace-pre-wrap rounded border border-[#B89254]/40 bg-[#B89254]/10 p-2 text-[11px] font-normal leading-5">
          <span className="block font-semibold">{shown.title}</span>
          {shown.body}
        </span>
      )}
    </>
  );
};
