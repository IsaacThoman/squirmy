/**
 * Media3 passes artwork URIs to other apps and keeps one for playback resumption.
 * For an authenticated cover, give it a private file instead. The Android engine sends
 * its bytes with the item. A late cover from a skipped song can never replace this one.
 */
type Cover = { uri: string; remove: () => void };

const retryDelays = [2000, 8000];

export class AndroidArtwork {
  private retry?: ReturnType<typeof setTimeout>;
  private selected?: { id: string; cover?: Cover };

  constructor(private readonly refresh: () => void, private readonly load = fetchCover) {}

  uri(id: string, url: string): string | undefined {
    if (id !== this.selected?.id) {
      this.clear();
      const selected = this.selected = { id };
      const attempt = (index: number) => {
        void this.load(url).then(cover => {
          if (this.selected !== selected) return cover.remove();
          this.selected.cover = cover;
          this.refresh();
        }, () => {
          const delay = retryDelays[index];
          if (this.selected !== selected || delay === undefined) return;
          this.retry = setTimeout(() => attempt(index + 1), delay);
        });
      };
      attempt(0);
    }
    return this.selected?.cover?.uri;
  }

  clear() {
    clearTimeout(this.retry);
    this.selected?.cover?.remove();
    this.selected = undefined;
  }
}

async function fetchCover(url: string): Promise<Cover> {
  const [{ File, Paths }, { uuid }, { fetchCoverFile }] = await Promise.all([
    import('expo-file-system'), import('expo'), import('../../downloads/mediaFile'),
  ]);
  const file = new File(Paths.cache, 'now-playing-' + uuid.v4());
  const remove = () => {
    try {
      if (file.exists) file.delete();
    } catch {
      // A cache eviction already released it.
    }
  };
  await fetchCoverFile(url, file, true);
  return { uri: file.uri, remove };
}
