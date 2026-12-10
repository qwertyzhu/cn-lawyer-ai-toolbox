import React from 'react';
import { useToolbox } from '../context/ToolboxContext';
import { splitBookCitations } from '../lib/citationCheck';

/** Renders a legal-basis line with each 《X》第N条 citation opening that article in offline search. */
export const CitedText: React.FC<{ text: string }> = ({ text }) => {
  const { openLawsSearch } = useToolbox();
  return (
    <>
      {splitBookCitations(text).map((seg, i) =>
        typeof seg === 'string' ? (
          <React.Fragment key={i}>{seg}</React.Fragment>
        ) : (
          <button
            key={i}
            type="button"
            onClick={() => openLawsSearch(seg.query)}
            title={`在离线法规中查看 ${seg.query}`}
            className="inline font-semibold underline decoration-[#B89254]/60 decoration-dotted underline-offset-4 hover:decoration-solid"
          >
            {seg.text}
          </button>
        )
      )}
    </>
  );
};
