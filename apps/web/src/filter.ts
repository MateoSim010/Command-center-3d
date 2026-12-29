/** Whether any of the texts contains every word that was typed, whatever its capitals. */
export function matchesFilter(query: string, ...texts: string[]): boolean {
  const all = texts.join('\n').toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word));
}
