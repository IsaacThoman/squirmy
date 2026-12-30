import { patchEntities, planChanges, type ChangePlan } from '@squirmy/client-core';
import type { ChangedEntity, EntityChange } from '@squirmy/contracts';
import { changedEntityKey } from '@squirmy/contracts/runtime';
import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';
import { libraryStoreOf } from '../library-store/registry';
import { seqAfter } from '../library-store/store';

type ChangeMessage = { changes: readonly EntityChange[]; own: boolean; seq?: string };
export type EntityChangeInfo = {
  seq?: string;
  remoteLikes: ChangePlan['fields'];
  /** Confirmed membership to restore if the newer heart that superseded it fails. */
  previousMembership?: ReadonlyMap<string, boolean>;
};

/** Applies all received patches in arrival order, then refetches only pages changed remotely. */
export class EntityChangeBatch {
  private pending: ChangeMessage[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly client: QueryClient,
    private readonly refetch: (keys: ChangePlan['refetch']) => void,
    private readonly applied: (plan: ChangePlan, info: EntityChangeInfo) => void,
    private readonly delayMs: number,
    private readonly hasPendingEcho: (entity: ChangedEntity, id: string) => boolean = () => false,
  ) {}

  add(message: ChangeMessage): void {
    if (!message.changes.length) return;
    this.pending.push(message);
    this.timer ??= setTimeout(() => this.run(), this.delayMs);
  }

  run(): void {
    const pending = this.pending;
    this.clear();
    if (!pending.length) return;
    let newest: string | null = null;
    const incoming: EntityChange[] = [];
    const remoteUpdates = new Set<string>();
    const remoteLikes = new Map<string, ChangePlan['fields'][number]>();
    let previousMembership: Map<string, boolean> | undefined;
    for (const { changes, own, seq } of pending) {
      if (seq !== undefined && seqAfter(seq, newest)) newest = seq;
      for (const change of changes) {
        if (change.kind === 'patch' && 'liked' in change.fields) {
          const key = `${change.entity}:${change.id}`;
          if (own) {
            remoteLikes.delete(key);
            // A newer local heart is waiting for its own echo. The old heart's membership
            // is stale too. Separate membership patches (e.g. a saved album's songs) still apply.
            if (this.hasPendingEcho(change.entity, change.id)) {
              const { liked: _stale, inLibrary, ...rest } = change.fields;
              if (inLibrary !== undefined) (previousMembership ??= new Map()).set(key, inLibrary);
              if (Object.keys(rest).length) incoming.push({ ...change, fields: rest });
              continue;
            }
          } else {
            remoteLikes.set(key, change);
          }
        }
        incoming.push(change);
        if (!own && change.kind === 'updated') {
          for (const id of change.ids) remoteUpdates.add(JSON.stringify(changedEntityKey(change.entity, id)));
        }
      }
    }
    const plan = planChanges(incoming);
    applyChanges(this.client, plan, { own: false, refetch: keys => {
      const remote = [];
      for (const queryKey of keys) {
        if (remoteUpdates.has(JSON.stringify(queryKey))) remote.push(queryKey);
        else void this.client.invalidateQueries({ queryKey, refetchType: 'none' });
      }
      if (remote.length) this.refetch(remote);
    } });
    this.applied(plan, { seq: newest ?? undefined, remoteLikes: [...remoteLikes.values()], previousMembership });
  }

  /** Drops queued changes when their account's socket goes away. */
  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
  }
}

// A multi-page answer keeps its other pages when one changes. Use client-core's
// entity index per page so those pages need no new walk. Answers with any extra
// fields still go through the whole-answer path, including those fields.
function hasMultiplePages(value: unknown): value is InfiniteData<unknown> {
  const data = value as InfiniteData<unknown> | undefined;
  if (!Array.isArray(data?.pages) || data.pages.length < 2 || !Array.isArray(data.pageParams)) return false;
  const keys = Object.keys(data);
  return keys.length === 2 && keys.includes('pages') && keys.includes('pageParams');
}

/** Heart lookups use the same indexes as patches, in the cache's original search order. */
export function* cachedAnswers(client: QueryClient): Iterable<unknown> {
  for (const query of client.getQueryCache().getAll()) {
    const data = query.state.data;
    if (hasMultiplePages(data)) {
      for (const part of Object.values(data)) {
        if (part === data.pages) yield* data.pages;
        else yield part;
      }
    } else yield data;
  }
}

function patchAnswer(data: unknown, patches: ChangePlan['patches']) {
  if (!hasMultiplePages(data)) return patchEntities(data, patches);
  let pages = data.pages;
  for (let i = 0; i < pages.length; i++) {
    const next = patchEntities(pages[i], patches);
    if (next === pages[i]) continue;
    if (pages === data.pages) pages = pages.slice();
    pages[i] = next;
  }
  const pageParams = patchEntities(data.pageParams, patches);
  return pages === data.pages && pageParams === data.pageParams ? data : { ...data, pages, pageParams };
}

// Keep the last confirmed flag for each affected song, scoped to the query that showed
// the optimistic change. Other songs and confirmed heart or availability patches still save.
const pendingBlocks = new WeakMap<Query, Map<string, { blocked: boolean }>>();

export function confirmedTrackData(query: Query | undefined, data: unknown): unknown {
  const pending = query && pendingBlocks.get(query);
  return pending ? patchAnswer(data, pending) : data;
}

/** A confirmation must dirty the saved page even when the on-screen flag already matches. */
function updatePendingBlocks(query: Query, plan: ChangePlan, provisional: boolean, changed: boolean): boolean {
  let pending = pendingBlocks.get(query);
  if (!pending && !(provisional && changed)) return false;
  let confirmed = false;
  for (const { entity, id, fields } of plan.fields) {
    if (entity !== 'track' || typeof fields.blocked !== 'boolean') continue;
    if (provisional && changed) {
      // A provisional block is a single toggle. Only answers with the opposite flag changed.
      if (!pending) {
        pending = new Map();
        pendingBlocks.set(query, pending);
      }
      if (!pending.has(id)) pending.set(id, { blocked: !fields.blocked });
    } else if (!provisional && pending?.delete(id)) confirmed = true;
  }
  if (pending?.size === 0) pendingBlocks.delete(query);
  return confirmed;
}

/**
 * Applies the server's `changes` (planned by client-core's `planChanges`) to the query
 * cache: values they carry are set on every cached copy of the entity in place, so rows
 * turn gray or playable and hearts and library marks follow without a list moving or being
 * fetched again; an entity's own page is refetched when only it shows what changed; a page
 * whose entity is gone is reset, so it says so instead of keeping the old copy. The library
 * store takes the patches too.
 */
export function applyChanges(
  queryClient: QueryClient,
  plan: ChangePlan,
  { own, refetch, provisional }: { own: boolean; refetch?: (keys: ChangePlan['refetch']) => void; provisional?: boolean },
): void {
  // The library kept on the device shows the same hearts, ratings and availability.
  // A block request can fail after account teardown. Only write a confirmed block to disk.
  if (!provisional && plan.patches.size > 0) libraryStoreOf(queryClient)?.patch(plan);
  if (plan.patches.size > 0) {
    for (const query of queryClient.getQueryCache().getAll()) {
      const data = query.state.data;
      if (data === undefined) continue;
      const patched = patchAnswer(data, plan.patches);
      const confirmed = updatePendingBlocks(query, plan, !!provisional, patched !== data);
      // Keeps the time the data was loaded: a patch does not make the rest of it fresh.
      if (patched !== data || confirmed) queryClient.setQueryData(query.queryKey, patched, { updatedAt: query.state.dataUpdatedAt });
    }
  }
  // As with invalidations, this device's own change is only marked stale; another device's
  // updates go through `ChangeRefetch` when supplied so off-screen screens wait until shown.
  if (!own && refetch && plan.refetch.length) refetch(plan.refetch);
  else for (const queryKey of plan.refetch) void queryClient.invalidateQueries({ queryKey, refetchType: own ? 'none' : 'active' });
  for (const queryKey of plan.gone) void queryClient.resetQueries({ queryKey });
}
