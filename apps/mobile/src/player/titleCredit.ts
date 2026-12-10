/**
 * Now Playing's title and artist line, as Apple Music sets them: a featured artist named in the
 * title ("Corazón de Neón (feat. VELA)") moves to the artist line, so the title fits its one line.
 * The credit keeps its own wording when it already names them ("Lumen feat. VELA"); otherwise
 * they join it after " feat. ". Anything else in brackets (a remix, a version) stays in the title.
 */
export function titleAndCredit(title: string, credit: string): { title: string; credit: string } {
  const match = /^(.*\S)\s*[([](?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]\s*$/i.exec(title);
  if (!match) return { title, credit };
  const [, rest, featured] = match as unknown as [string, string, string];
  const names = featured.trim();
  if (!names) return { title, credit };
  if (!credit) return { title: rest, credit: `feat. ${names}` };
  const named = credit.toLocaleLowerCase().includes(names.toLocaleLowerCase());
  return { title: rest, credit: named ? credit : `${credit} feat. ${names}` };
}
