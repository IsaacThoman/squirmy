import { useLocalSearchParams, useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { useCrossfadeAvailable, useEqualizerAvailable } from '../playback';
import { useWatchSnapshot } from '../watch/store';
import { supportsPasskeys } from '../../modules/passkeys';
import { useAccount } from './AccountProvider';
import { AccountPagesSheet } from './AccountPages';
import { equalizerPage } from './EqualizerPage';
import {
  AudioFormatPage, CrossfadePage, InterfaceSettingsPage, LibrarySettingsPage, NormalizationPage, PasskeysPage, PrivacyPage, ScrobblingPage,
  StoragePage, StreamingQualityPage, UnavailableSettingsPage, WatchPage,
} from './SettingsPage';

/**
 * A settings subpage opened directly as a sheet on iOS; Settings normally pushes these inside its
 * own sheet. Unavailable or unknown sections render a closeable message rather than an empty trap.
 */
export function SettingsSectionScreen({ section: explicit }: { section?: string } = {}) {
  const router = useRouter();
  const params = useLocalSearchParams<{ section?: string }>();
  const section = explicit ?? (Array.isArray(params.section) ? params.section[0] : params.section);
  const { state } = useAccount();
  const external = state.status === 'signedIn' ? state.server.external : undefined;
  const isExternal = Boolean(external);
  const showRatings = !isExternal || external?.kind === 'subsonic' || external?.kind === 'plex';
  const passkeysAvailable = state.status === 'signedIn' && !isExternal && Boolean(state.server.passkeysAvailable && supportsPasskeys());
  const equalizerAvailable = useEqualizerAvailable();
  const crossfadeAvailable = useCrossfadeAvailable();
  const watch = useWatchSnapshot();
  const onClose = () => closeSheet(router);

  const page = (() => {
    switch (section) {
      case 'audio-format': return isExternal ? null : <AudioFormatPage onClose={onClose} />;
      case 'streaming-quality': return <StreamingQualityPage onClose={onClose} />;
      case 'normalization': return <NormalizationPage onClose={onClose} />;
      case 'equalizer': return equalizerAvailable ? equalizerPage('settings/equalizer') : null;
      case 'crossfade': return crossfadeAvailable ? <CrossfadePage onClose={onClose} /> : null;
      case 'library': return showRatings ? <LibrarySettingsPage onClose={onClose} /> : null;
      case 'interface': return <InterfaceSettingsPage onClose={onClose} />;
      case 'storage': return <StoragePage onClose={onClose} />;
      case 'watch': return !isExternal && watch?.paired ? <WatchPage onClose={onClose} /> : null;
      case 'scrobbling': return isExternal ? null : <ScrobblingPage onClose={onClose} />;
      case 'privacy': return isExternal ? null : <PrivacyPage onClose={onClose} />;
      case 'passkeys': return passkeysAvailable ? <PasskeysPage onClose={onClose} /> : null;
      default: return null;
    }
  })();

  return <AccountPagesSheet>{page ?? <UnavailableSettingsPage onClose={onClose} />}</AccountPagesSheet>;
}
