import { patchEntities, planChanges, type ChangePlan } from '@squirmy/client-core';
import { changedEntityKey, type ChangedEntity, type EntityChange } from '@squirmy/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { libraryStoreOf } from '../library-store/registry';
import { seqAfter } from '../library-store/store';

type ChangeMessage = { changes: readonly EntityChange[]; own: boolean; seq?: string };
export type EntityChangeInfo = { seq?: string; remoteLikes: ChangePlan['fields'] };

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
    for (const { changes, own, seq } of pending) {
      if (seq !== undefined && seqAfter(seq, newest)) newest = seq;
      for (const change of changes) {
        if (change.kind === 'patch' && 'liked' in change.fields) {
          const key = `${change.entity}:${change.id}`;
          if (own) {
            remoteLikes.delete(key);
            // A newer local heart change for this entity is still waiting on its own echo:
            // ignore the stale `liked` from this superseded echo so rapid toggles cannot snap back.
            if (this.hasPendingEcho(change.entity, change.id)) {
              const { liked: _stale, ...rest } = change.fields;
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
    this.applied(plan, { seq: newest ?? undefined, remoteLikes: [...remoteLikes.values()] });
  }

  /** Drops queued changes when their account's socket goes away. */
  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
  }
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
  { own, refetch }: { own: boolean; refetch?: (keys: ChangePlan['refetch']) => void },
): void {
  // The library kept on the device shows the same hearts, ratings and availability.
  if (plan.patches.size > 0) libraryStoreOf(queryClient)?.patch(plan);
  if (plan.patches.size > 0) {
    for (const query of queryClient.getQueryCache().getAll()) {
      const data = query.state.data;
      if (data === undefined) continue;
      const patched = patchEntities(data, plan.patches);
      // Keeps the time the data was loaded: a patch does not make the rest of it fresh.
      if (patched !== data) queryClient.setQueryData(query.queryKey, patched, { updatedAt: query.state.dataUpdatedAt });
    }
  }
  // As with invalidations, this device's own change is only marked stale; another device's
  // updates go through `ChangeRefetch` when supplied so off-screen screens wait until shown.
  if (!own && refetch && plan.refetch.length) refetch(plan.refetch);
  else for (const queryKey of plan.refetch) void queryClient.invalidateQueries({ queryKey, refetchType: own ? 'none' : 'active' });
  for (const queryKey of plan.gone) void queryClient.resetQueries({ queryKey });
}
