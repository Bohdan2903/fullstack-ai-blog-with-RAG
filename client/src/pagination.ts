// Page numbers around the current one, the first and the last, with gaps: 1 … 4 5 [6] 7 8 … 20
// A gap is a string "gap-<next page>", a page is a number.
export function pageWindow(page: number, pages: number, around = 2): (number | string)[] {
  const shown = new Set<number>([1, pages]);
  for (let p = page - around; p <= page + around; p += 1) if (p >= 1 && p <= pages) shown.add(p);
  const sorted = [...shown].sort((a, b) => a - b);
  const out: (number | string)[] = [];
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    if (prev !== undefined && p - prev > 1) out.push(`gap-${p}`);
    out.push(p);
  });
  return out;
}
