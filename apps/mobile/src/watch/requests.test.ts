import { ApiError } from '@squirmy/client-core';
import { describe, expect, it, vi } from 'vitest';
import { answerWatch, type WatchRequestDeps } from './requests';

const selected = 'https://music.test/root|u1';

function deps(extra: Partial<WatchRequestDeps> = {}): WatchRequestDeps {
  return {
    waitForRestore: async () => true,
    accountKey: () => selected,
    lookup: vi.fn(async () => ({ id: 'pairing-1', deviceKind: 'watch' as const })),
    approve: vi.fn(async () => ({ ok: true })),
    wake: async () => ({ deviceId: 'phone-1', name: 'Isa’s iPhone' }),
    ...extra,
  };
}

describe('the watch’s requests', () => {
  it.each([selected, undefined])('approves a watch code with the same account (watch sent %s)', async accountKey => {
    const app = deps();
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'abcd-2345', accountKey }, app)).toEqual({ ok: true });
    expect(app.lookup).toHaveBeenCalledWith('ABCD2345');
    expect(app.approve).toHaveBeenCalledWith('pairing-1', 'ABCD2345');
  });

  it.each(['https://music.test/root|u2', 'https://music.test/other|u1'])('refuses a stale phone account before lookup (%s)', async current => {
    const app = { ...deps(), accountKey: () => current };
    const answer = await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345', accountKey: selected }, app);
    expect(answer).toEqual({ ok: false, error: 'account_changed' });
    expect(app.lookup).not.toHaveBeenCalled();
    expect(app.approve).not.toHaveBeenCalled();
  });

  it.each([selected, undefined])('never changes accounts between lookup and approval (watch sent %s)', async accountKey => {
    let current = selected;
    const app = {
      ...deps(),
      accountKey: () => current,
      lookup: vi.fn(async () => {
        current = 'https://music.test/root|u2';
        return { id: 'pairing-1', deviceKind: 'watch' as const };
      }),
    };
    const answer = await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345', accountKey }, app);
    expect(app.lookup).toHaveBeenCalledOnce();
    expect(answer).toEqual({ ok: false, error: 'account_changed' });
    expect(app.approve).not.toHaveBeenCalled();
  });

  it('never approves a code that is not a watch’s', async () => {
    const app = deps({ lookup: vi.fn(async () => ({ id: 'pairing-2', deviceKind: 'tv' as const })) });
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345' }, app)).toEqual({ ok: false, error: 'not_watch' });
    expect(app.approve).not.toHaveBeenCalled();
  });

  it('says why it could not', async () => {
    expect(await answerWatch({ t: 'signIn.approve', userCode: '12' }, deps())).toEqual({ ok: false, error: 'invalid_code' });
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345' }, deps({ accountKey: () => null }))).toEqual({ ok: false, error: 'signed_out' });
    expect(await answerWatch({ t: 'phone.wake' }, deps({ waitForRestore: async () => false }))).toEqual({ ok: false, error: 'signed_out' });
    const failing = (status: number) => deps({ lookup: async () => { throw new ApiError(status, 'x', 'x'); } });
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345' }, failing(0))).toEqual({ ok: false, error: 'offline' });
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345' }, failing(404))).toEqual({ ok: false, error: 'expired' });
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345' }, failing(500))).toEqual({ ok: false, error: 'failed' });
    expect(await answerWatch({ t: 'phone.dance' }, deps())).toEqual({ ok: false, error: 'unknown' });
  });

  it('wakes the phone’s session and names this phone as a device', async () => {
    expect(await answerWatch({ t: 'phone.wake' }, deps())).toEqual({ ok: true, deviceId: 'phone-1', name: 'Isa’s iPhone' });
    expect(await answerWatch({ t: 'phone.wake' }, deps({ wake: async () => null }))).toEqual({ ok: false, error: 'offline' });
  });
});
