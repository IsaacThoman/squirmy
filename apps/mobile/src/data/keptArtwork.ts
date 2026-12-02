/** A place covers are kept on the device: the downloads or the streaming cache. */
export type ArtworkKeeper = {
  subscribe(listener: () => void): () => void;
  getArtVersion(): number;
  artworkUri(artworkId: string): string | null;
};

/**
 * The covers kept on the device, by artwork id, for every `Cover` on screen. The downloads
 * tell their listeners on every progress tick (four times a second) and the streaming cache
 * on every change; each cover following both checked its own copy on every one of those. This
 * listens to both once, looks again only when a cover was kept or dropped, and tells only the
 * covers whose copy changed. Going offline tells the covers that have a copy, which then show it.
 */
export class KeptArtwork {
  private keepers: readonly ArtworkKeeper[] = [];
  private stops: (() => void)[] = [];
  private versions: readonly number[] = [];
  private offline = false;
  private readonly listeners = new Map<string, Set<() => void>>();
  /** What each followed cover was last told, by artwork id. */
  private readonly known = new Map<string, string | null>();
  private readonly everyListener = new Set<() => void>();
  private changes = 0;

  /** Follows these keepers instead of the previous ones. */
  setKeepers(keepers: readonly ArtworkKeeper[]): void {
    this.stops.forEach(stop => stop());
    this.keepers = keepers;
    this.versions = keepers.map(keeper => keeper.getArtVersion());
    this.stops = keepers.map(keeper => keeper.subscribe(this.keeperChanged));
    this.refresh();
  }

  setOffline(offline: boolean): void {
    if (offline === this.offline) return;
    this.offline = offline;
    for (const [artworkId, uri] of this.known) if (uri) this.notify(artworkId);
    this.changed();
  }

  isOffline(): boolean {
    return this.offline;
  }

  /** The local copy of a cover, from a download or a cached track. */
  uri(artworkId: string): string | null {
    for (const keeper of this.keepers) {
      const uri = keeper.artworkUri(artworkId);
      if (uri) return uri;
    }
    return null;
  }

  /** Calls `listener` when the cover's copy, or whether it should be shown offline, changes. */
  subscribe(artworkId: string, listener: () => void): () => void {
    let set = this.listeners.get(artworkId);
    if (!set) {
      set = new Set();
      this.listeners.set(artworkId, set);
      this.known.set(artworkId, this.uri(artworkId));
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size) return;
      this.listeners.delete(artworkId);
      this.known.delete(artworkId);
    };
  }

  /**
   * Calls `listener` whenever any cover is kept or dropped, or the connection comes or goes:
   * for a list that draws hundreds of covers at once (the native queue), which reads `uri` for
   * each rather than follow each one.
   */
  subscribeAll(listener: () => void): () => void {
    this.everyListener.add(listener);
    return () => { this.everyListener.delete(listener); };
  }

  /** Counts the changes `subscribeAll` reports. */
  version(): number {
    return this.changes;
  }

  dispose(): void {
    this.stops.forEach(stop => stop());
    this.stops = [];
    this.keepers = [];
  }

  private readonly keeperChanged = () => {
    const versions = this.keepers.map(keeper => keeper.getArtVersion());
    if (versions.every((version, index) => version === this.versions[index])) return;
    this.versions = versions;
    this.refresh();
    this.changed();
  };

  private changed(): void {
    this.changes += 1;
    for (const listener of [...this.everyListener]) listener();
  }

  private refresh(): void {
    for (const [artworkId, before] of this.known) {
      const now = this.uri(artworkId);
      if (now === before) continue;
      this.known.set(artworkId, now);
      this.notify(artworkId);
    }
  }

  private notify(artworkId: string): void {
    for (const listener of [...(this.listeners.get(artworkId) ?? [])]) listener();
  }
}
