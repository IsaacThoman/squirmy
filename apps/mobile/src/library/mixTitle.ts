/**
 * A daily mix's name as iOS titles it, as Apple Music names its mixes ("Chill Mix"): the
 * server's "Mix 3 · Indie Folk" (its slot and label, which web and Android show as written) is
 * the "Indie Folk Mix". The slot only orders the mixes, and the label already tells them apart.
 * Any other name (a custom mix's, "Similar to …") is the user's or already a title, and stays.
 */
export function mixTitle(name: string): string {
  const match = /^Mix \d+ · (.+)$/.exec(name);
  return match ? `${match[1]} Mix` : name;
}
