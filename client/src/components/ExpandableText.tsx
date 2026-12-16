import { useId, useState } from 'react';

interface ExpandableTextProps {
  text: string;
  limit?: number;
  className?: string;
}

// Long text shown as a preview with a "Show more" / "Show less" toggle. The preview is cut on a
// word boundary near `limit` characters; short texts are shown whole, without a button.
export default function ExpandableText({ text, limit = 280, className = '' }: ExpandableTextProps) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const long = text.length > limit;

  let shown = text;
  if (long && !expanded) {
    const cut = text.slice(0, limit);
    const lastSpace = cut.lastIndexOf(' ');
    shown = `${(lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
  }

  return (
    <div className={`expandable ${className}`}>
      <p id={id} className="expandable-text">{shown}</p>
      {long && (
        <button
          type="button"
          className="link-button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
