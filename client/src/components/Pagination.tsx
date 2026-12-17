import { Link, useSearchParams } from 'react-router-dom';
import type { To } from 'react-router-dom';
import { pageWindow } from '../pagination';

interface PaginationProps {
  page: number;
  pages: number;
}

// One look for every cell of the pager, so the current page, a link and a disabled arrow all keep
// the same size and the row never shifts.
const CELL = 'min-w-9 rounded-lg border px-3 py-1.5 text-sm text-center no-underline transition';
const LINK = `${CELL} border-line bg-surface text-ink hover:border-accent hover:text-accent`;
const CURRENT = `${CELL} border-accent bg-accent text-accent-ink font-semibold`;
const DISABLED = `${CELL} border-transparent text-muted opacity-50`;

// Links to other pages. The page lives in the URL (?page=), next to the other query
// parameters (the tag filter), so a page can be shared and Back works.
export default function Pagination({ page, pages }: PaginationProps) {
  const [searchParams] = useSearchParams();
  if (pages <= 1) return null;

  const hrefFor = (p: number): To => {
    const params = new URLSearchParams(searchParams);
    if (p === 1) params.delete('page');
    else params.set('page', String(p));
    const qs = params.toString();
    return { search: qs ? `?${qs}` : '' };
  };

  return (
    <nav className="mt-10 flex flex-wrap items-center justify-center gap-1.5" aria-label="Pages">
      {page > 1 ? (
        <Link to={hrefFor(page - 1)} rel="prev" className={LINK}>‹ Prev</Link>
      ) : (
        <span className={DISABLED} aria-hidden="true">‹ Prev</span>
      )}
      {pageWindow(page, pages).map((p) =>
        typeof p === 'string' ? (
          <span key={p} className="text-muted px-1" aria-hidden="true">…</span>
        ) : p === page ? (
          <span key={p} className={CURRENT} aria-current="page">{p}</span>
        ) : (
          <Link key={p} to={hrefFor(p)} aria-label={`Page ${p}`} className={LINK}>{p}</Link>
        ),
      )}
      {page < pages ? (
        <Link to={hrefFor(page + 1)} rel="next" className={LINK}>Next ›</Link>
      ) : (
        <span className={DISABLED} aria-hidden="true">Next ›</span>
      )}
    </nav>
  );
}
