import { Link, useSearchParams } from 'react-router-dom';
import type { To } from 'react-router-dom';
import { pageWindow } from '../pagination';

interface PaginationProps {
  page: number;
  pages: number;
}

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
    <nav className="pagination" aria-label="Pages">
      {page > 1 ? (
        <Link to={hrefFor(page - 1)} rel="prev">‹ Prev</Link>
      ) : (
        <span className="disabled" aria-hidden="true">‹ Prev</span>
      )}
      {pageWindow(page, pages).map((p) =>
        typeof p === 'string' ? (
          <span key={p} className="gap" aria-hidden="true">…</span>
        ) : p === page ? (
          <span key={p} className="current" aria-current="page">{p}</span>
        ) : (
          <Link key={p} to={hrefFor(p)} aria-label={`Page ${p}`}>{p}</Link>
        ),
      )}
      {page < pages ? (
        <Link to={hrefFor(page + 1)} rel="next">Next ›</Link>
      ) : (
        <span className="disabled" aria-hidden="true">Next ›</span>
      )}
    </nav>
  );
}
