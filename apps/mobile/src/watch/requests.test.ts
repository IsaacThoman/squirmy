import { ApiError } from '@squirmy/client-core';
import { describe, expect, it, vi } from 'vitest';
import { answerWatch, type WatchRequestDeps } from './requests';

function deps(extra: Partial<WatchRequestDeps> = {}): WatchRequestDeps {
  return {
    signedIn: async () => true,
    lookup: vi.fn(async () => ({ id: 'pairing-1', deviceKind: 'watch' as const })),
    approve: vi.fn(async () => ({ ok: true })),
    wake: async () => ({ deviceId: 'phone-1', name: 'Isa’s iPhone' }),
    ...extra,
  };
}

describe('the watch’s requests', () => {
  it('approves the watch’s own pairing code with the phone’s session', async () => {
    const app = deps();
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'abcd-2345' }, app)).toEqual({ ok: true });
    expect(app.lookup).toHaveBeenCalledWith('ABCD2345');
    expect(app.approve).toHaveBeenCalledWith('pairing-1', 'ABCD2345');
  });

  it('never approves a code that is not a watch’s', async () => {
    const app = deps({ lookup: vi.fn(async () => ({ id: 'pairing-2', deviceKind: 'tv' as const })) });
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345' }, app)).toEqual({ ok: false, error: 'not_watch' });
    expect(app.approve).not.toHaveBeenCalled();
  });

  it('says why it could not', async () => {
    expect(await answerWatch({ t: 'signIn.approve', userCode: '12' }, deps())).toEqual({ ok: false, error: 'invalid_code' });
    expect(await answerWatch({ t: 'signIn.approve', userCode: 'ABCD2345' }, deps({ signedIn: async () => false }))).toEqual({ ok: false, error: 'signed_out' });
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
