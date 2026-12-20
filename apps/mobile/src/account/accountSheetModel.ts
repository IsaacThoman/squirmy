import { formatBytes, plural } from '@squirmy/client-core';
import { useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';
import * as Haptics from 'expo-haptics';
import { useIsFocused, useRouter } from 'expo-router';
import { useRef } from 'react';
import { Platform } from 'react-native';
import { closeSheet } from '../closeSheet';
import { useUserSettings } from '../data/queries';
import { showAlert } from '../dialog';
import { useDownloadsSummary } from '../downloads/DownloadsProvider';
import { deviceNoun } from '../thisDevice';
import { appVersion } from './address';
import { useAccount, useSignedInApi } from './AccountProvider';
import type { AccountChoice } from './accounts';
import { useRemoveAccount } from './storageUsage';

/**
 * About as long as a sheet takes to slide away. The closed sheet's route is already gone,
 * so no transition event reaches this screen to say when it has.
 */
const dismissMs = 400;

/** This app's version and build, for bug reports: `Squirmy for iOS 1.0.0 (12)`. */
export function appLine(): string {
  // Android's build is the version code set in app.json (expo-constants reads no native one there).
  const build = Platform.OS === 'ios' ? Constants.platform?.ios?.buildNumber : Constants.expoConfig?.android?.versionCode?.toString();
  return `Squirmy for ${Platform.OS === 'ios' ? 'iOS' : 'Android'} ${appVersion(Constants.expoConfig?.version, build)}`.trim();
}

/** What the account sheet shows and does, on every platform: the accounts, downloads, and signing out. */
export function useAccountSheet() {
  const router = useRouter();
  const { state, unsaved, accounts, signOut, addAccount, switchTo } = useAccount();
  const remove = useRemoveAccount();
  const downloads = useDownloadsSummary();
  const kept = Boolean(downloads?.collections.length);
  const others = accounts.filter(account => !account.current);
  // The sheet closes first, and the account goes once it is off screen: otherwise the next
  // screen appears beneath a sheet still showing this account while it slides away.
  // Guard against double-taps during the 400ms dismissal so closeSheet and perform run at most once.
  const leaving = useRef(false);
  const leave = (perform: () => void) => () => {
    if (leaving.current) return;
    leaving.current = true;
    closeSheet(router);
    setTimeout(perform, dismissMs);
  };
  /** Sign out's question, its explanation and the signing out, for a dialog that asks them. */
  const signOutPrompt = () => {
    if (state.status !== 'signedIn') return null;
    // Downloads belong to this account on this server and wait for its next sign-in; Storage removes them.
    const message = kept && downloads
      ? `You can sign back in at any time. The ${plural(downloads.count, 'song')} (${formatBytes(downloads.usedBytes)}) you downloaded stay on this ${deviceNoun()} for then; remove them in Settings, under Storage.`
      : 'You can sign back in at any time.';
    // Android's dialog headline stays one short line; the server is named in its body.
    const [title, body] = signOutText(state.server.name, message);
    return { title, message: body, signOut: leave(signOut) };
  };
  const confirmSignOut = () => {
    const prompt = signOutPrompt();
    if (!prompt) return;
    void Haptics.selectionAsync();
    showAlert(prompt.title, prompt.message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign Out', style: 'destructive', onPress: prompt.signOut },
    ]);
  };
  return {
    router, state, unsaved, others, kept,
    keptLine: downloads ? `${plural(downloads.count, 'song')} · ${formatBytes(downloads.usedBytes)}` : '',
    keptSongs: downloads?.count ? plural(downloads.count, 'song') : undefined,
    close: () => closeSheet(router),
    switchTo: (key: string) => leave(() => void switchTo(key)),
    removeAccount: (account: AccountChoice) => { if (!leaving.current) remove(account); },
    addAccount: Platform.OS === 'ios' && !Platform.isTV ? leave(() => router.push('/add-account')) : leave(addAccount),
    confirmSignOut,
    signOutPrompt,
  };
}

/** Who else on the server is listening now, while the sheet is on screen, for people who share it. */
export function useListeningNow() {
  const api = useSignedInApi();
  const { state } = useAccount();
  const mobileSettings = useUserSettings();
  const focused = useIsFocused();
  const activity = useQuery({
    queryKey: ['me', 'activity'],
    queryFn: () => api!.userdata.activity(),
    enabled: focused && !!api,
    gcTime: 0,
    retry: false,
    refetchInterval: 15_000,
  });
  const allowExplicit = state.status === 'signedIn' && !state.user.explicitRestricted && mobileSettings.data?.allowExplicit !== false;
  const items = focused && !activity.isError && activity.isFetchedAfterMount
    ? activity.data?.items.filter(item => allowExplicit || !item.track.explicit)
    : null;
  return items ?? [];
}

/**
 * Sign out's question and its explanation. iOS asks "Sign out of <server>?"; Android's dialog
 * headline is "Sign out?" so a server's name never breaks it over two lines, and the server is
 * named first in the body.
 */
export function signOutText(server: string, message: string): [string, string] {
  return Platform.OS === 'android'
    ? ['Sign out?', `You’ll be signed out of ${server}. ${message}`]
    : [`Sign out of ${server}?`, message];
}
