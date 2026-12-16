import type { MixDetail } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { Platform } from 'react-native';
import { closeSheet } from '../closeSheet';
import { loadFailure } from '../data/errors';
import { useMix } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { SheetAction, SheetFrame, SheetLoading, SheetNote } from '../SheetUI';
import { useCapabilities } from './capabilities';
import { findTemplate } from './customMix';
import { CustomMixForm } from './CustomMixScreen';
import { pageHref, useCurrentTab } from './links';

// Android draws the loading and error states in Material (src/material), which iOS never loads.
const MaterialPlaceholder = Platform.OS === 'android'
  ? (require('./CustomMixChrome') as typeof import('./CustomMixChrome')).CustomMixPlaceholder
  : null;

/**
 * The sheet that makes a custom mix (no `id`), from `template` when one is named, then opens it;
 * or edits the custom mix `id` names, once it has loaded.
 */
export function CustomMixSheet({ id, template }: { id?: string; template?: string }) {
  const router = useRouter();
  const tab = useCurrentTab();
  const { customMixes } = useCapabilities();
  const close = () => closeSheet(router);
  const saved = (mix: MixDetail, created: boolean) => {
    close();
    if (created) router.navigate(pageHref(tab, 'songs', `mix~${mix.id}`));
  };
  if (!customMixes) {
    const message = 'Custom mixes need a Squirmy server.';
    if (MaterialPlaceholder) return <MaterialPlaceholder title="Custom mix" onClose={close} error={message} />;
    return <SheetFrame title="Custom Mix" onClose={close}>
      <SheetNote>{message}</SheetNote>
      <SheetAction title="Close" onPress={close} />
    </SheetFrame>;
  }
  if (id) return <EditCustomMix id={id} onClose={close} onSaved={saved} />;
  return <CustomMixForm template={findTemplate(template)?.id} onClose={close} onSaved={saved} />;
}

export function EditCustomMix({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void }) {
  const mix = useMix(id);
  const { offline } = useRealtime();
  // The recipe comes with the server's answer: a copy from the device's library may predate it.
  if (mix.data?.custom && mix.data.config && !mix.isPlaceholderData) return <CustomMixForm mix={mix.data} onClose={onClose} onSaved={onSaved} />;
  const fetching = mix.isFetching || mix.fetchStatus === 'fetching';
  const retry = () => {
    void mix.refetch();
  };
  let error: string | undefined;
  let onRetry: (() => void) | undefined;
  if (mix.data && !mix.data.custom && !mix.isPlaceholderData) {
    error = 'Only mixes you made can be edited.';
  } else if (mix.isError && !fetching) {
    const failure = loadFailure(mix.error);
    error = `Couldn’t load this mix. ${failure.description}`;
    if (failure.retry) onRetry = retry;
  } else if (mix.fetchStatus === 'paused' || offline) {
    error = 'Couldn’t load this mix. Check your connection to the server.';
    onRetry = retry;
  } else if (mix.data?.custom && !mix.data.config && !mix.isPlaceholderData && !fetching) {
    error = 'Couldn’t load this mix’s settings. Try again.';
    onRetry = retry;
  } else if (!mix.data && !fetching && mix.fetchStatus === 'idle') {
    error = 'Couldn’t load this mix. Check your connection to the server.';
    onRetry = retry;
  }
  if (MaterialPlaceholder) return <MaterialPlaceholder title="Edit mix" onClose={onClose} error={error} onRetry={onRetry} />;
  return <SheetFrame title="Edit Mix" onClose={onClose}>
    {error ? <>
      <SheetNote error>{error}</SheetNote>
      {onRetry && <SheetAction title="Try Again" onPress={onRetry} />}
      <SheetAction title="Close" secondary={Boolean(onRetry)} onPress={onClose} />
    </> : <SheetLoading label="Loading mix" />}
  </SheetFrame>;
}
