import type { MixDetail } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Platform } from 'react-native';
import { closeSheet } from '../closeSheet';
import { loadFailure } from '../data/errors';
import { useMix } from '../data/queries';
import { SheetFrame, SheetNote } from '../SheetUI';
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
  const close = () => closeSheet(router);
  const saved = (mix: MixDetail, created: boolean) => {
    close();
    if (created) router.navigate(pageHref(tab, 'songs', `mix~${mix.id}`));
  };
  if (id) return <EditCustomMix id={id} onClose={close} onSaved={saved} />;
  return <CustomMixForm template={findTemplate(template)?.id} onClose={close} onSaved={saved} />;
}

function EditCustomMix({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void }) {
  const mix = useMix(id);
  // The recipe comes with the server's answer: a copy from the device's library may predate it.
  if (mix.data?.custom && mix.data.config && !mix.isPlaceholderData) return <CustomMixForm mix={mix.data} onClose={onClose} onSaved={onSaved} />;
  const error = mix.isError ? `Couldn’t load this mix. ${loadFailure(mix.error).description}`
    : mix.data && !mix.data.custom ? 'Only mixes you made can be edited.' : undefined;
  if (MaterialPlaceholder) return <MaterialPlaceholder title="Edit mix" onClose={onClose} error={error} />;
  return <SheetFrame title="Edit Mix" onClose={onClose}>
    {error ? <SheetNote error>{error}</SheetNote> : <ActivityIndicator />}
  </SheetFrame>;
}
