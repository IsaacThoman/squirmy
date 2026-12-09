/** Words Apple's title case leaves in lower case inside a label: short articles, conjunctions and prepositions. */
const minor = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'over', 'the', 'to', 'up', 'via', 'with']);

/**
 * A menu label in Apple's title case ("Add to Queue", "Go to Album", "Remove from Library"):
 * every word capitalised but the minor ones inside the label. Words that already carry capitals
 * (a name, "1×") are left as they are, so a song or an artist named in a label keeps its spelling.
 * The rest of the app writes its menu labels in sentence case, which this turns into the iOS form
 * where the player draws them.
 */
export function titleCase(label: string): string {
  const words = label.split(' ');
  return words.map((word, index) => {
    if (!word || /[A-Z]/.test(word.slice(1)) || /^[^a-z]/.test(word)) return word;
    const bare = word.toLowerCase();
    // The first word and the last are always capitalised, as are words after a colon.
    const edge = index === 0 || index === words.length - 1 || words[index - 1]!.endsWith(':');
    if (!edge && minor.has(bare)) return word;
    return word[0]!.toUpperCase() + word.slice(1);
  }).join(' ');
}

