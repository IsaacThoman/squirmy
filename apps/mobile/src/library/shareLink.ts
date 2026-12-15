import { ApiError, artworkUrl, streamUrl } from '@squirmy/client-core';
import type { Artwork, ShareExpiry, ShareKind } from '@squirmy/contracts';
import { Platform, Share } from 'react-native';
import { useServerUrl, useSharingEnabled, useSignedInApi, type Api } from '../account/AccountProvider';
import { useRealtime } from '../data/realtime';
import { showAlert } from '../dialog';
import { useCapabilities } from './capabilities';
import { shareExpiryChoices, sheetChoice } from './shareChoices';
import { requestShareLink } from './shareLinkRequest';

/**
 * What a public link is made for: an album, a playlist, or a song with the album it is shown from.
 * iPhone and iPad show `title`, `by` and `artwork` at the top of the share sheet.
 */
export type ShareLinkTarget = { kind: ShareKind; id: string; albumId?: string | null; title: string; by?: string | null; artwork?: Artwork | null };

export { shareExpiryChoices, sheetChoice };

export const shareLinkMessage = 'Anyone with the link can see it and listen, as this server allows, without an account. How long should it work?';

/** Why a link could not be made, in a sentence. */
export function shareLinkFailure(error: unknown): string {
  return error instanceof ApiError && error.status !== 0 ? error.message : 'Check your connection and try again.';
}

/**
 * Share from a menu, as web's Share…: makes a link on the server that works for `expiresIn`,
 * then opens the share sheet with it. The link is shown only there; the server keeps only its
 * hash, and the web app's settings list and revoke it. iOS chooses how long in the menu itself
 * (Share's submenu, `withShareChoices` and `useShareChoices`), so it always passes `expiresIn`.
 * Without one, Android asks in a Material dialog of its own (`ShareLinkDialogHost`), which lists
 * the choices and shows a failure in place to try again; anything else asks in an alert.
 */
export function shareLink(api: Api, serverUrl: string, target: ShareLinkTarget, expiresIn?: ShareExpiry) {
  const create = async (expiry: ShareExpiry) => {
    const link = await api.share.create({ kind: target.kind, id: target.id, albumId: target.albumId ?? null, expiresIn: expiry });
    return streamUrl(serverUrl, { url: link.url ?? '' });
  };
  const make = async (expiry: ShareExpiry) => {
    try {
      const url = await create(expiry);
      const shareNatively = Platform.OS === 'ios' && !Platform.isTV
        ? (await import('../../modules/menus')).shareLinkNatively : null;
      if (shareNatively) {
        // The link alone, its preview naming the item and showing its art, as Apple Music shares.
        const image = target.artwork ? artworkUrl(serverUrl, target.artwork, 300) : null;
        await shareNatively(url, target.by ? `${target.title} · ${target.by}` : target.title, image);
        return;
      }
      // iOS shares the title beside the link; elsewhere there is only the message.
      await Share.share(Platform.OS === 'ios' ? { url, message: target.title } : { message: url });
    } catch (error) {
      showAlert('Couldn’t make a share link', shareLinkFailure(error));
    }
  };
  if (expiresIn) return void make(expiresIn);
  if (Platform.OS === 'android') {
    requestShareLink({ title: target.title, create });
    return;
  }
  showAlert(`Share “${target.title}”`, shareLinkMessage, [
    ...shareExpiryChoices.map(choice => ({ text: choice.label, onPress: () => void make(choice.expiresIn) })),
    { text: 'Cancel', style: 'cancel' as const },
  ]);
}

/**
 * Share on a page: a public link while the server allows them and the app is online, else
 * the item's name, as before links existed. `text` is that name.
 */
export function useShareItem() {
  const api = useSignedInApi();
  const serverUrl = useServerUrl();
  const capabilities = useCapabilities();
  const sharing = useSharingEnabled() && capabilities.sharing;
  const { offline } = useRealtime();
  return (target: ShareLinkTarget, text: string) => {
    if (!capabilities.sharing) return;
    if (api && sharing && !offline) return shareLink(api, serverUrl, target);
    void Share.share({ message: text }).catch(() => showAlert('Sharing unavailable'));
  };
}

/**
 * iOS: Share for a page's or a tile's menu as a submenu of how long the link works, each choice
 * making the link and opening the share sheet with it (no alert between). Undefined where there
 * is no link to choose for (sharing off, offline, Android, the TV): Share then shares `text` or
 * asks as `useShareItem` does.
 */
export function useShareChoices() {
  const api = useSignedInApi();
  const serverUrl = useServerUrl();
  const capabilities = useCapabilities();
  const sharing = useSharingEnabled() && capabilities.sharing;
  const { offline } = useRealtime();
  return (target: ShareLinkTarget): { title: string; icon: string; onPress: () => void }[] | undefined => {
    if (Platform.OS !== 'ios' || Platform.isTV || !api || !sharing || offline) return undefined;
    return shareExpiryChoices.map(choice => ({ title: sheetChoice(choice), icon: '', onPress: () => shareLink(api, serverUrl, target, choice.expiresIn) }));
  };
}
