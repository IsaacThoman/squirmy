import { ApiError } from '@squirmy/client-core';
import { PairingUserCode, type PairingDeviceKind } from '@squirmy/contracts';
import { useMutation } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import { SheetAction, SheetField, SheetFrame, SheetInfo, SheetNote, SheetRows } from '../SheetUI';
import { closeSheet } from '../closeSheet';
import { sentenceCase } from '../dialogButtons';
import { useAccount } from './AccountProvider';

export function PairTvSheet() {
  const router = useRouter();
  const { code, server } = useLocalSearchParams<{ code?: string; server?: string }>();
  const { state } = useAccount();
  if (state.status !== 'signedIn') return null;
  const onClose = () => closeSheet(router);
  const sameServer = typeof server === 'string' && new URL(state.server.url).origin === server;
  if (code && !sameServer) {
    return <SheetFrame title={pairingTitle} onClose={onClose}>
      <SheetNote error>This link is for a different server. Switch to an account on that server or approve in your browser.</SheetNote>
    </SheetFrame>;
  }
  return <PairingForm key={`${state.server.url}:${state.user.id}:${code ?? ''}`}
    initialCode={sameServer ? PairingUserCode.safeParse(code).data : undefined}
    account={state.user.displayName ?? state.user.username} onClose={onClose} />;
}

function PairingForm({ initialCode, account, onClose }: { initialCode?: string; account: string; onClose: () => void }) {
  return <SheetFrame title={pairingTitle} onClose={onClose}><PairingSteps initialCode={initialCode} account={account} onDone={onClose} /></SheetFrame>;
}

/**
 * Entering a device's code, checking which device asks, and approving it: the sheet's content,
 * which iOS also pushes inside the account sheet (`onDone` then goes back to it).
 */
export function PairingSteps({ initialCode, account, onDone }: { initialCode?: string; account: string; onDone: () => void }) {
  const { api } = useAccount();
  const [input, setInput] = useState(initialCode ?? '');
  const [invalid, setInvalid] = useState(false);
  const lookup = useMutation({ mutationFn: (code: string) => api!.auth.lookupTvPairing({ code }) });
  const approve = useMutation({
    mutationFn: ({ id, code }: { id: string; code: string }) => api!.auth.approveTvPairing({ id, code }),
  });
  const find = lookup.mutate;
  useEffect(() => {
    if (initialCode) find(initialCode);
  }, [find, initialCode]);

  const submit = () => {
    if (lookup.isPending) return;
    const code = PairingUserCode.safeParse(input);
    if (!code.success) return setInvalid(true);
    Keyboard.dismiss();
    find(code.data);
  };
  const error = lookup.error ?? approve.error;
  const preview = lookup.data;
  const code = lookup.variables ?? '';
  const words = pairingWords[preview?.deviceKind ?? 'tv'];
  return (
    <>
      {approve.isSuccess ? <>
        <SheetNote>{words.done}</SheetNote>
        <SheetAction title="Done" confirms onPress={onDone} />
      </> : preview ? <>
        <SheetRows><SheetInfo title={`Sign in ${preview.deviceName}?`} subtitle={`IP address ${preview.ipAddress}`} icon={words.icon} /></SheetRows>
        <SheetNote>{`Approve only if your ${words.noun} shows ${code.slice(0, 4)}-${code.slice(4)}. It will sign in as ${account}.`}</SheetNote>
        <SheetAction title={approve.isPending ? 'Approving…' : label(`Approve ${words.Noun}`)} disabled={approve.isPending} confirms
          onPress={() => approve.mutate({ id: preview.id, code })} />
        <SheetAction title={label('Enter Another Code')} disabled={approve.isPending} secondary onPress={() => {
          approve.reset();
          lookup.reset();
          setInput('');
        }} />
      </> : <>
        <SheetNote>Enter the code your Apple TV or Apple Watch shows, or the one in your Squirmy speaker’s log or status page.</SheetNote>
        <SheetField label="Code" value={input} maxLength={9} onChange={value => { setInput(value.toUpperCase()); setInvalid(false); lookup.reset(); }} onSubmit={submit} />
        <SheetAction title={lookup.isPending ? label('Looking Up Code…') : 'Continue'} disabled={!input.trim() || lookup.isPending} confirms onPress={submit} />
      </>}
      {invalid && <SheetNote error>Enter the eight characters the device shows.</SheetNote>}
      {error && <SheetNote error>{error instanceof ApiError && error.status > 0 ? error.message : 'Couldn’t reach the server. Try again.'}</SheetNote>}
    </>
  );
}

/** iOS's labels are Apple's title case; Android's Material ones are sentence case ("Sign in a device"). */
const label = (text: string) => Platform.OS === 'ios' ? text : sentenceCase(text);
export const pairingTitle = label('Sign In a Device');

/** How the approval names the device asking to sign in: an Apple TV, a Squirmy speaker or an Apple Watch. */
const pairingWords: Record<PairingDeviceKind, { noun: string; Noun: string; icon: string; done: string }> = {
  tv: { noun: 'TV', Noun: 'TV', icon: 'appletv', done: 'Your Apple TV will finish signing in automatically.' },
  speaker: { noun: 'speaker', Noun: 'Speaker', icon: 'hifispeaker', done: 'Your speaker will finish signing in by itself, then shows up in your devices.' },
  // Usually the watch's own iPhone approves it without this sheet; this is for another phone, or a watch set up apart.
  watch: { noun: 'Apple Watch', Noun: 'Apple Watch', icon: 'applewatch', done: 'Your Apple Watch will finish signing in automatically.' },
};
