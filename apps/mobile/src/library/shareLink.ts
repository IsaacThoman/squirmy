import { ApiError, streamUrl } from '@squirmy/client-core';
import type { ShareExpiry, ShareKind } from '@squirmy/contracts';
import { Platform, Share } from 'react-native';
import { useServerUrl, useSharingEnabled, useSignedInApi, type Api } from '../account/AccountProvider';
import { useRealtime } from '../data/realtime';
import { showAlert } from '../dialog';
import { titleCase } from '../dialogButtons';
import { requestShareLink } from './shareLinkRequest';

/** What a public link is made for: an album, a playlist, or a song with the album it is shown from. */
export type ShareLinkTarget = { kind: ShareKind; id: string; albumId?: string | null; title: string };

/** The web dialog's choices, in its words. */
export const shareExpiryChoices: { label: string; expiresIn: ShareExpiry }[] = [
  { label: '1 day', expiresIn: '1d' },
  { label: '7 days', expiresIn: '7d' },
  { label: '30 days', expiresIn: '30d' },
  { label: 'Until I revoke it', expiresIn: 'never' },
];

export const shareLinkMessage = 'Anyone with the link can see it and listen, as this server allows, without an account. How long should it work?';

/** The iPhone's confirmation dialog says it shorter; its choices say the rest ("For 7 Days"). */
const shareSheetMessage = 'Anyone with the link can listen, without an account, until it expires.';

/** A choice in the iPhone's dialog, in title case: "For 7 Days", "Until I Revoke It". */
export function sheetChoice(choice: { label: string; expiresIn: ShareExpiry }): string {
  return titleCase(choice.expiresIn === 'never' ? choice.label : `For ${choice.label}`);
}

/** Why a link could not be made, in a sentence. */
export function shareLinkFailure(error: unknown): string {
  return error instanceof ApiError && error.status !== 0 ? error.message : 'Check your connection and try again.';
}

/**
 * Share from a menu, as web's Share…: asks how long the link should work, makes it on the
 * server, then opens the share sheet with it. The link is shown only there; the server keeps
 * only its hash, and the web app's settings list and revoke it. iOS asks in a confirmation dialog;
 * Android asks in a Material dialog of its own (`ShareLinkDialogHost`), which lists the choices
 * and shows a failure in place to try again.
 */
export function shareLink(api: Api, serverUrl: string, target: ShareLinkTarget) {
  const create = async (expiresIn: ShareExpiry) => {
    const link = await api.share.create({ kind: target.kind, id: target.id, albumId: target.albumId ?? null, expiresIn });
    return streamUrl(serverUrl, { url: link.url ?? '' });
  };
  if (Platform.OS === 'android') {
    requestShareLink({ title: target.title, create });
    return;
  }
  const make = async (expiresIn: ShareExpiry) => {
    try {
      const url = await create(expiresIn);
      // iOS shares the title beside the link; elsewhere there is only the message.
      await Share.share(Platform.OS === 'ios' ? { url, message: target.title } : { message: url });
    } catch (error) {
      showAlert('Couldn’t make a share link', shareLinkFailure(error));
    }
  };
  const sheet = Platform.OS === 'ios' && !Platform.isTV;
  showAlert(
    `Share “${target.title}”`,
    sheet ? shareSheetMessage : shareLinkMessage,
    [
      ...shareExpiryChoices.map(choice => ({ text: sheet ? sheetChoice(choice) : choice.label, onPress: () => void make(choice.expiresIn) })),
      { text: 'Cancel', style: 'cancel' as const },
    ],
    { sheet },
  );
}

/**
 * Share on a page: a public link while the server allows them and the app is online, else
 * the item's name, as before links existed. `text` is that name.
 */
export function useShareItem() {
  const api = useSignedInApi();
  const serverUrl = useServerUrl();
  const sharing = useSharingEnabled();
  const { offline } = useRealtime();
  return (target: ShareLinkTarget, text: string) => {
    if (api && sharing && !offline) return shareLink(api, serverUrl, target);
    void Share.share({ message: text }).catch(() => showAlert('Sharing unavailable'));
  };
}
