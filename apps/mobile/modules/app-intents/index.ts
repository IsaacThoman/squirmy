import { requireOptionalNativeModule, type EventSubscription } from 'expo';

/** What the widgets show and Siri suggests from, written whole into the App Group (`SurfaceSnapshot` in Swift). */
export type SurfaceSnapshot = {
  version: 1;
  signedIn: boolean;
  nowPlaying: SurfaceNowPlaying | null;
  recent: SurfaceItem[];
  updatedAt: number;
};

export type SurfaceNowPlaying = {
  title: string;
  artist?: string;
  album?: string;
  /** A cover's file name: a key of the `artwork` map passed with the snapshot. */
  artwork?: string;
  color?: string;
  playing: boolean;
  /** Where the song was at `anchorAt` (epoch milliseconds). */
  positionMs: number;
  anchorAt: number;
  durationMs: number;
  /** The other device playing, while this phone is a remote. */
  device?: string;
};

export type SurfaceItem = {
  /** `album:<id>`, `artist:<id>`, `playlist:<id>`, `liked`, or `mix:<id>`. */
  id: string;
  kind: 'album' | 'artist' | 'playlist' | 'liked' | 'mix';
  title: string;
  subtitle?: string;
  artwork?: string;
  color?: string;
  /** File names of the covers a list's drawn cover shows, `artwork` first: a playlist's mosaic, a mix's row. */
  covers?: string[];
  /** The one colour of a mix's drawn cover. */
  tone?: string;
  link: string;
};

/** Something Siri or Shortcuts can play, as `MusicEntity` in Swift. */
export type IntentItem = { id: string; kind: SurfaceItem['kind'] | 'track'; title: string; subtitle?: string; artworkUrl?: string };

/** Something fed to SiriKit's media suggestions (`INUpcomingMediaManager` and `INPlayMediaIntent` donations). */
export type MediaSuggestionItem = IntentItem & {
  /** Cached file name in the shared artwork folder, when already fetched for widgets. */
  artwork?: string;
};

export type IntentRequest = {
  id: string;
  action: string;
  expiresAt: number;
  payload: Record<string, unknown>;
};

export type DownloadActivityState = { title: string; detail: string; done: number; total: number; finished: boolean };

type AppIntentsModule = {
  /** The build has the widget extension and its App Group. */
  hasWidgets: boolean;
  /** The build includes SiriKit's `INPlayMediaIntent` capability for Lock Screen media suggestions. */
  hasMediaSuggestions?: boolean;
  setListening(listening: boolean): void;
  takePendingURLs?(): Promise<string[]>;
  respond(id: string, result: Record<string, unknown> | null, error: string | null): void;
  /** `artwork` maps each cover's file name to the URL (or downloaded file) it comes from. */
  setSnapshot(snapshot: SurfaceSnapshot, artwork: Record<string, string>): Promise<void>;
  donate(item: IntentItem): Promise<void>;
  setMediaSuggestions?(items: MediaSuggestionItem[]): Promise<void>;
  donateMediaSuggestion?(item: MediaSuggestionItem): Promise<void>;
  clearMediaSuggestions?(): Promise<void>;
  clearMusicMemory?(): Promise<void>;
  setDownloadActivity(state: DownloadActivityState | null): Promise<void>;
  addListener(event: 'onCancel', listener: (event: { id: string }) => void): EventSubscription;
  addListener(event: 'onRequest', listener: (request: IntentRequest) => void): EventSubscription;
};

/** iOS only; `null` on the TV, other platforms and where the app runs without its native modules (Expo Go). */
export default requireOptionalNativeModule<AppIntentsModule>('SquirmyAppIntents');
