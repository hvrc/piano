// Dealing engraved systems onto printed pages. Pure arithmetic, kept apart from the drawing
// so it can be tested without a canvas.

/**
 * Deal `count` systems onto pages: `perFirst` fit on the first page (the title block eats into
 * it) and `perRest` on each one after. Returns each page's half-open range of system indices.
 * A page always takes at least one system, so an absurdly small page gives one system per page
 * rather than looping for ever.
 */
export function paginate(count: number, perFirst: number, perRest: number): [number, number][] {
  if (count <= 0) return [];
  const pages: [number, number][] = [];
  let i = 0;
  let cap = Math.max(1, Math.floor(perFirst));
  while (i < count) {
    const end = Math.min(count, i + cap);
    pages.push([i, end]);
    i = end;
    cap = Math.max(1, Math.floor(perRest));
  }
  return pages;
}
