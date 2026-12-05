import type { PhoneContext, PhoneMessage, WatchDownload, WatchDownloadKind, WatchState, WatchStatus } from '../../modules/watch';
import type { RowAction } from '../library/BrowseControls';

/** What can be kept on the watch: an album, a playlist, Liked Songs, a mix, a song. */
export type WatchTarget = { kind: WatchDownloadKind; id: string; title: string };

/** Asked of the watch and not yet in its status: `add` until it lists the item, `remove` until it no longer does. */
export type WatchRequests = ReadonlyMap<string, 'add' | 'remove'>;

export const watchKey = ({ kind, id }: Pick<WatchTarget, 'kind' | 'id'>) => `${kind}:${id}`;

/** The account the phone uses, for the watch's `phone.context`. */
export function phoneContext(
  account: { serverUrl: string; userId: string; username: string; displayName: string | null } | null,
  device: { id: string; name: string },
): PhoneContext {
  const base = { deviceId: device.id, deviceName: device.name };
  if (!account) return { signedIn: false, ...base };
  return {
    signedIn: true,
    accountKey: `${account.serverUrl}|${account.userId}`,
    serverUrl: account.serverUrl,
    userId: account.userId,
    username: account.username,
    ...account.displayName ? { displayName: account.displayName } : {},
    ...base,
  };
}

/** The accounts signed in before and no longer: the watch follows the phone signing out of them. */
export function signedOut(before: ReadonlySet<string>, after: ReadonlySet<string>): string[] {
  return [...before].filter(key => !after.has(key));
}

/**
 * The watch's status for this account: what it said, when it is signed in to the same account
 * (or has not said yet, so a request can wait for it), else null.
 */
export function statusFor(watch: WatchState | null, accountKey: string | null): WatchStatus | null {
  const status = watch?.installed ? watch.status : undefined;
  return status?.signedIn && status.accountKey === accountKey ? status : null;
}

/** Whether a page offers the watch's actions: a watch with Squirmy is paired and is not signed in to someone else. */
export function offersWatch(watch: WatchState | null, accountKey: string | null): boolean {
  if (!watch?.installed || !accountKey) return false;
  const status = watch.status;
  return !status?.signedIn || status.accountKey === accountKey;
}

/** Whether the watch keeps `target` (or was asked to): what "Remove from Apple Watch" needs. */
export function onWatch(target: Pick<WatchTarget, 'kind' | 'id'>, status: WatchStatus | null, requests: WatchRequests): boolean {
  const requested = requests.get(watchKey(target));
  if (requested) return requested === 'add';
  return Boolean(status?.downloads?.some(download => download.kind === target.kind && download.id === target.id));
}

/**
 * Per account, what a watch signed in to one account still has to hear of: what was asked for
 * the others it has ignored or forgotten, so waiting for it would never end.
 */
export function requestsOfSignedIn(requests: ReadonlyMap<string, WatchRequests>, status: WatchStatus | undefined): ReadonlyMap<string, WatchRequests> {
  if (!status?.signedIn || !status.accountKey) return requests;
  const kept = [...requests].filter(([account]) => account === status.accountKey);
  return kept.length === requests.size ? requests : new Map(kept);
}

/** Requests the watch's status has caught up with are dropped. */
export function settleRequests(requests: WatchRequests, status: WatchStatus | null): WatchRequests {
  if (!status) return requests;
  const listed = new Set((status.downloads ?? []).map(watchKey));
  const next = new Map([...requests].filter(([key, request]) => listed.has(key) !== (request === 'add')));
  return next.size === requests.size ? requests : next;
}

export function downloadMessage(target: WatchTarget, accountKey: string, add: boolean): PhoneMessage {
  return add
    ? { t: 'download.add', kind: target.kind, id: target.id, title: target.title, accountKey }
    : { t: 'download.remove', kind: target.kind, id: target.id, accountKey };
}

/** "Download to Apple Watch" or "Remove from Apple Watch", for a page's ⋯ menu. */
export function watchAction(kept: boolean, run: (add: boolean) => void): RowAction {
  return kept
    ? { title: 'Remove from Apple Watch', icon: 'applewatch.slash', destructive: true, onPress: () => run(false) }
    : { title: 'Download to Apple Watch', icon: 'applewatch', onPress: () => run(true) };
}

/** A download on the watch as Settings lists it. */
export type WatchDownloadRow = { key: string; target: WatchTarget; title: string; detail: string; progress: number | null; failed: boolean };

const kindNames: Record<WatchDownloadKind, string> = { album: 'Album', playlist: 'Playlist', liked: 'Playlist', mix: 'Mix', track: 'Song' };

/** The watch's downloads, then those asked for that it has not listed yet. */
export function downloadRows(status: WatchStatus | null, requests: WatchRequests, pendingTitles: ReadonlyMap<string, string>): WatchDownloadRow[] {
  const listed = (status?.downloads ?? []).filter(download => requests.get(watchKey(download)) !== 'remove');
  const rows = listed.map(download => ({
    key: watchKey(download), target: { kind: download.kind, id: download.id, title: download.title }, title: download.title,
    detail: downloadDetail(download), progress: download.state === 'downloading' && download.total > 0 ? download.done / download.total : null,
    failed: download.state === 'failed',
  }));
  const shown = new Set(rows.map(row => row.key));
  for (const [key, request] of requests) {
    if (request !== 'add' || shown.has(key)) continue;
    const [kind, ...id] = key.split(':') as [WatchDownloadKind, ...string[]];
    const title = pendingTitles.get(key) ?? '';
    rows.push({ key, target: { kind, id: id.join(':'), title }, title, detail: `${kindNames[kind]} · Waiting for your Apple Watch`, progress: null, failed: false });
  }
  return rows;
}

function downloadDetail(download: WatchDownload): string {
  const kind = kindNames[download.kind];
  switch (download.state) {
    case 'queued': return `${kind} · Waiting`;
    case 'downloading': return `${kind} · ${download.done} of ${songs(download.total)}`;
    case 'failed': return `${kind} · Couldn’t download${download.done ? ` all songs (${download.done} of ${download.total})` : ''}`;
    case 'done': return [kind, songs(download.total), download.bytes > 0 ? formatBytes(download.bytes) : null].filter(Boolean).join(' · ');
  }
}

const songs = (count: number) => `${count} ${count === 1 ? 'song' : 'songs'}`;

export function formatBytes(bytes: number): string {
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  if (bytes < 1e9) return `${Math.round(bytes / 1e6)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/** What Settings says about the watch: whether it runs Squirmy, and who it is signed in as. */
export function watchSummary(watch: WatchState, accountKey: string | null): { app: string; account: string; note: string | null } {
  if (!watch.installed) {
    return { app: 'Not Installed', account: '—', note: 'Install Squirmy on your Apple Watch in the Watch app’s Available Apps, then open it there.' };
  }
  const status = watch.status;
  const app = watch.reachable ? 'Open' : 'Installed';
  if (!status) return { app, account: 'Unknown', note: 'Open Squirmy on your Apple Watch: it signs in with this iPhone’s account.' };
  if (!status.signedIn) return { app, account: 'Not Signed In', note: 'Open Squirmy on your Apple Watch: it signs in with this iPhone’s account.' };
  const name = status.username ?? 'Signed In';
  if (status.accountKey !== accountKey) {
    return { app, account: name, note: 'Your Apple Watch is signed in to another account, so this iPhone can’t send it downloads.' };
  }
  return { app, account: name, note: null };
}

/** The watch's request, answered: approving its pairing code, or waking this phone's session. */
export type WatchAnswer = { ok: true; [key: string]: unknown } | { ok: false; error: string };
