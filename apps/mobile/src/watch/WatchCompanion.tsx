import { useEffect, useRef, useState } from 'react';
import Watch from '../../modules/watch';
import { useAccount } from '../account/AccountProvider';
import { accountKey } from '../account/accounts';
import { clientDevice } from '../account/storage';
import { useRealtime } from '../data/realtime';
import { useSessionRuntime, useSessionSelection } from '../playback';
import { Waiters } from '../waiters';
import { phoneContext, signedOut } from './model';
import { answerWatch } from './requests';

type Native = NonNullable<typeof Watch>;

/** How long a request waits for the account of an app launched for it, and for the session to connect. */
const startWaitMs = 10_000;
const connectWaitMs = 12_000;
/** Once awake, the session stays connected this long for the watch to hand playback over. */
const awakeMs = 60_000;

/**
 * The iPhone's side of Squirmy for Apple Watch, mounted with the app (also when it starts
 * without a window for the watch). Renders nothing. It tells the watch which account the phone
 * uses (`phone.context`) and which it signed out of (`signOut`), approves the watch's pairing
 * code when the watch signs in through the phone, and connects the playback session when the
 * watch wants to play on the phone.
 */
export function WatchCompanion() {
  return Watch?.isAvailable ? <Companion native={Watch} /> : null;
}

function Companion({ native }: { native: Native }) {
  const { state, api, accounts } = useAccount();
  const { holdOpen } = useRealtime();
  const runtime = useSessionRuntime();
  // Read here so a change renders, and the requests waiting for it hear of it.
  const connection = useSessionSelection(snapshot => snapshot.connection, Object.is);
  const [device, setDevice] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => void clientDevice().then(setDevice, () => undefined), []);

  // The account the phone uses, sent again whenever it changes; not while it is restoring.
  const signedIn = state.status === 'signedIn' && !state.server.external ? state : null;
  const account = signedIn && { serverUrl: signedIn.server.url, userId: signedIn.user.id, username: signedIn.user.username, displayName: signedIn.user.displayName };
  const context = device && state.status !== 'restoring' ? JSON.stringify(phoneContext(account || null, device)) : null;
  useEffect(() => {
    if (context) native.setContext(JSON.parse(context)).catch(() => undefined);
  }, [context, native]);

  // Accounts that were signed in and no longer are: a watch signed in through the phone signs out too.
  const known = useRef<ReadonlySet<string> | null>(null);
  const signedInKeys = accounts.filter(choice => choice.signedIn && !choice.server.external).map(choice => choice.key).sort().join('\n');
  useEffect(() => {
    if (state.status === 'restoring') return;
    const now = new Set(signedInKeys ? signedInKeys.split('\n') : []);
    for (const accountKey of known.current ? signedOut(known.current, now) : []) {
      native.send({ t: 'signOut', accountKey }).catch(() => undefined);
    }
    known.current = now;
  }, [native, signedInKeys, state.status]);

  // Requests read the app as it is when they run, not as it was when they arrived.
  const key = account && api ? accountKey(account.serverUrl, account.userId) : null;
  const live = useRef({ state, key, api, runtime, device, connection });
  live.current = { state, key, api, runtime, device, connection };
  const [waiters] = useState(() => new Waiters());
  useEffect(() => waiters.notify());

  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const releases = new Set<() => void>();
    const wake = async () => {
      const release = holdOpen();
      releases.add(release);
      const online = await waiters.until(() => live.current.runtime !== null && live.current.connection === 'online', connectWaitMs);
      if (!online) {
        releases.delete(release);
        release();
        return null;
      }
      // Held a little longer: the watch transfers playback here next.
      const timer = setTimeout(() => {
        timers.delete(timer);
        releases.delete(release);
        release();
      }, awakeMs);
      timers.add(timer);
      const device = live.current.device ?? await clientDevice();
      return { deviceId: device.id, name: device.name };
    };
    const subscription = native.addListener('onRequest', ({ id, message }) => {
      void answerWatch(message, {
        waitForRestore: () => waiters.until(() => live.current.state.status !== 'restoring', startWaitMs),
        accountKey: () => live.current.key,
        lookup: code => live.current.api!.auth.lookupTvPairing({ code }),
        approve: (pairing, code) => live.current.api!.auth.approveTvPairing({ id: pairing, code }),
        wake,
      }).then(reply => native.respond(id, reply));
    });
    native.setListening(true);
    return () => {
      native.setListening(false);
      subscription.remove();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const release of releases) release();
      releases.clear();
    };
  }, [holdOpen, native, waiters]);

  return null;
}
