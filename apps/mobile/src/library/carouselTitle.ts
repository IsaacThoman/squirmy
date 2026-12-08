/**
 * A mix's title for the medium card, which is too narrow for "Mix 2 · Synthwave, Pop" on two
 * lines: its number as a small overline and what it is (the genres) as the title, which wraps to
 * up to three lines and shrinks a little before it would be cut. Other titles stay whole.
 */
export function compactTitle(title: string): { lead: string | null; name: string } {
  const at = title.indexOf(' · ');
  if (at <= 0 || at + 3 >= title.length) return { lead: null, name: title };
  return { lead: title.slice(0, at), name: title.slice(at + 3) };
}
