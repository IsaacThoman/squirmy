import { queryKeys, type JamInfo, type JamQueuePolicy, type JamRequest } from '@squirmy/contracts';
import { useQuery } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Platform, Share } from 'react-native';
import { useServerUrl, useSignedInApi } from './account/AccountProvider';
import { closeSheet } from './closeSheet';
import { announce } from './inlineFeedback';
import { jamFailure, usePlaybackState } from './playback';
import { jamIdFrom } from './player/jam';
import { SheetAction, SheetField, SheetFrame, SheetNote, SheetPickerRow, SheetRow, SheetRows } from './SheetUI';
import { deviceNoun } from './thisDevice';
import { showAlert } from './dialog';
import { titleCase } from './dialogButtons';

const ios = Platform.OS === 'ios';
/** iOS labels are Apple's title case; Android's Material ones keep the sentence case they are written in. */
const label = (text: string) => ios ? titleCase(text) : text;

const policies: readonly { value: JamQueuePolicy; label: string }[] = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'host', label: 'Only me' },
];

/**
 * Listen together: start a listening session and share it, join one from a link, or, in one,
 * see who listens and leave (or, as its host, invite people, choose who adds songs and end it).
 */
export function ListenTogetherSheet() {
  const router = useRouter();
  // Opened from the device picker on Android, it took that sheet's place; back returns to it.
  const { from } = useLocalSearchParams<{ from?: string }>();
  const back = Platform.OS === 'android' && from === 'devices' ? () => router.replace('/devices') : undefined;
  const { jam, canJam, detached } = usePlaybackState();
  const { busy, failure, run } = useJamRun();
  const close = () => closeSheet(router);
  return (
    <SheetFrame title={label(jam ? 'Listening together' : 'Listen together')} onClose={close} onBack={back}>
      {!canJam
        ? <SheetNote>This server can’t listen together yet.</SheetNote>
        : jam
          ? <RunningJam jam={jam} busy={busy} run={run} onDone={close} />
          : <StartJam detached={detached} busy={busy} run={run} />}
      {failure && <SheetNote error>{failure}</SheetNote>}
    </SheetFrame>
  );
}

/**
 * Asks the server to start, join, change or leave a listening session: which request waits on
 * it (`busy`, its key), and why the last one was refused (`failure`). `then` runs once it is done.
 */
export function useJamRun() {
  const { actions } = usePlaybackState();
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const run: Run = async (key, request, then) => {
    if (busy) return;
    void Haptics.selectionAsync();
    setBusy(key);
    setFailure(null);
    const result = await actions.jam(request);
    setBusy(null);
    if (!result.ok) {
      const message = jamFailure(result.error);
      setFailure(message);
      announce(message);
      return;
    }
    then?.();
  };
  return { busy, failure, run };
}

export type Run = (key: string, request: JamRequest, then?: () => void) => Promise<void>;

function StartJam({ detached, busy, run }: { detached: boolean; busy: string | null; run: Run }) {
  const [link, setLink] = useState('');
  const join = () => {
    const jamId = jamIdFrom(link);
    if (!jamId) return showAlert('That isn’t an invite link', 'Paste the link someone shared with you.');
    void run('join', { action: 'join', jamId });
  };
  if (detached) return <SheetNote>{`This ${deviceNoun()} plays separately. Rejoin your other devices to listen together.`}</SheetNote>;
  return <>
    <SheetNote>{ios ? 'People on this server hear what you play, in step, on their own devices.'
      : 'Invite people on this server to hear what you play, each on their own device, in step. You choose what plays.'}</SheetNote>
    <SheetAction title={busy === 'start' ? 'Starting…' : label('Start listening together')} disabled={busy !== null} onPress={() => void run('start', { action: 'start' })} />
    <SheetField label={ios ? 'Invite Link' : 'Paste an invite link to join'} value={link} onChange={setLink} onSubmit={join} url />
    {link.trim() !== '' && <SheetRows>
      <SheetRow title="Join" icon="person.2.fill" busy={busy === 'join'} onPress={join} />
    </SheetRows>}
  </>;
}

export function RunningJam({ jam, busy, run, onDone }: { jam: JamInfo; busy: string | null; run: Run; onDone: () => void }) {
  const hosting = jam.role === 'host';
  const serverUrl = useServerUrl();
  const host = jam.members.find(member => member.userId === jam.hostUserId);
  const link = `${serverUrl.replace(/\/+$/, '')}/jam/${encodeURIComponent(jam.id)}`;
  const remove = (userId: string, name: string) => showAlert(`Remove ${name}?`, 'They stop hearing what you play.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => void run(`remove:${userId}`, { action: 'remove', userId }) },
  ], { sheet: true });
  return <>
    <SheetNote>{hosting ? 'Everyone hears what you play.' : `You’re listening with ${host?.name ?? 'the host'}. They choose what plays.`}</SheetNote>
    <SheetRows>
      {jam.members.map(member => (
        <SheetRow key={member.userId} title={member.name} icon={member.userId === jam.hostUserId ? 'crown.fill' : 'person.crop.circle.fill'}
          subtitle={member.userId === jam.hostUserId ? 'Host' : hosting && !ios ? 'Tap to remove' : undefined}
          hint={hosting && member.userId !== jam.hostUserId ? 'Removes them' : undefined}
          busy={busy === `remove:${member.userId}`}
          onPress={() => { if (hosting && member.userId !== jam.hostUserId) remove(member.userId, member.name); }} />
      ))}
    </SheetRows>
    {hosting && <>
      <SheetRows>
        <SheetRow title={label('Share invite link')} icon="square.and.arrow.up" hint="Anyone with an account on this server can join"
          onPress={() => void Share.share({ message: link, url: link }).catch(() => undefined)} />
      </SheetRows>
      <InvitePeople jam={jam} busy={busy} run={run} />
      <SheetPickerRow label={label('Who can add songs')} value={jam.queuePolicy} options={policies}
        onChange={queuePolicy => void run('settings', { action: 'settings', queuePolicy })} />
    </>}
    {!hosting && <SheetNote>{jam.queuePolicy === 'everyone' ? 'Anything you play is added to the queue for everyone.' : 'Only the host adds songs.'}</SheetNote>}
    <SheetRows>
      {hosting
        ? <SheetRow title={label('End for everyone')} icon="stop.circle" destructive busy={busy === 'end'} onPress={() => void run('end', { action: 'end' }, onDone)} />
        : <SheetRow title="Leave" icon="rectangle.portrait.and.arrow.right" destructive busy={busy === 'leave'} onPress={() => void run('leave', { action: 'leave' }, onDone)} />}
    </SheetRows>
  </>;
}

/** The server's other people: each invited one gets the invite wherever they are signed in. */
function InvitePeople({ jam, busy, run }: { jam: JamInfo; busy: string | null; run: Run }) {
  const api = useSignedInApi();
  const people = useQuery({ queryKey: queryKeys.jamPeople(), queryFn: () => api!.sessions.jamPeople(), enabled: Boolean(api) });
  const [invited, setInvited] = useState<ReadonlySet<string>>(new Set());
  const listed = new Set(jam.members.map(member => member.userId));
  const others = (people.data?.items ?? []).filter(person => !listed.has(person.userId));
  if (!others.length) return null;
  return (
    <SheetRows>
      {others.map(person => (
        <SheetRow key={person.userId} title={`Invite ${person.name}`} icon={invited.has(person.userId) ? 'checkmark.circle' : 'person.crop.circle.badge.plus'}
          subtitle={invited.has(person.userId) ? 'Invited' : undefined} busy={busy === `invite:${person.userId}`}
          onPress={() => void run(`invite:${person.userId}`, { action: 'invite', userIds: [person.userId] }, () => setInvited(new Set([...invited, person.userId])))} />
      ))}
    </SheetRows>
  );
}
