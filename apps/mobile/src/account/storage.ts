import 'expo-sqlite/localStorage/install';

import type { ClientDevice } from '@squirmy/contracts';
import { uuid } from 'expo';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import Storage from 'expo-sqlite/kv-store';
import { Platform } from 'react-native';
import { deviceKind, deviceNoun } from '../thisDevice';
import { AccountStore, type AccountBackend } from './accounts';
import { Keychain } from './keychain';

const listKey = 'squirmy.accounts.v1';
const deviceKey = 'squirmy.device-id';
const tvListKey = 'squirmy.tv.accounts.v1';
// Readable while the phone is locked, so background playback can keep talking to the server.
const access = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

/** Holds the tokens and the device id. When it refuses, they last only until the app quits. */
export const keychain = new Keychain({
  getItemAsync: key => SecureStore.getItemAsync(key, access),
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value, access),
  deleteItemAsync: key => SecureStore.deleteItemAsync(key, access),
});

async function readLocalAsync(key: string): Promise<string | null> {
  try {
    return (await Storage.getItemAsync(key)) ?? null;
  } catch {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
}

async function writeLocalAsync(key: string, value: string | null): Promise<void> {
  try {
    if (value === null) await Storage.removeItemAsync(key);
    else await Storage.setItemAsync(key, value);
  } catch {
    try {
      if (value === null) globalThis.localStorage?.removeItem(key);
      else globalThis.localStorage?.setItem(key, value);
    } catch {
      // The app still works for this launch; the next one starts at Connect.
    }
  }
}

/**
 * On the phone the list of accounts is not secret and lives in app storage, which an
 * uninstall removes; each token is in the keychain. On Apple TV, tvOS may purge app
 * storage, so the list lives in the keychain too.
 */
function accountBackend(): AccountBackend {
  const tokenKey = (id: string) => `${Platform.isTV ? 'squirmy.tv.token' : 'squirmy.token'}.${id}`;
  const tokens = {
    getToken: (id: string) => keychain.get(tokenKey(id)),
    setToken: (id: string, token: string) => keychain.set(tokenKey(id), token),
    removeToken: (id: string) => keychain.remove(tokenKey(id)),
  };
  if (Platform.isTV) {
    return { ...tokens, read: () => keychain.get(tvListKey), write: json => keychain.set(tvListKey, json) };
  }
  return { ...tokens, read: () => readLocalAsync(listKey), write: json => writeLocalAsync(listKey, json) };
}

/** The saved accounts on this device. One per `AccountProvider`. */
export function createAccountStore(): AccountStore {
  return new AccountStore(accountBackend(), { newId: () => uuid.v4() });
}

let device: Promise<ClientDevice> | undefined;

/** This install as the server sees it. The id is generated once and kept in the keychain. */
export async function clientDevice(): Promise<ClientDevice> {
  device ??= (async () => {
    let id = await keychain.get(deviceKey);
    if (!id) {
      id = uuid.v4();
      await keychain.set(deviceKey, id);
    }
    const noun = deviceNoun();
    const name = (Device.deviceName || Device.modelName || (noun === 'phone' ? 'Phone' : noun)).slice(0, 80);
    return { id, name, kind: deviceKind() };
  })();
  return device;
}


const usernamesKey = 'squirmy.usernames.v1';

function readUsernames(): Record<string, string> {
  try {
    const json = globalThis.localStorage?.getItem(usernamesKey);
    return json ? JSON.parse(json) as Record<string, string> : {};
  } catch {
    return {};
  }
}

/** The username last signed in with on this server from this device, to fill in next time. */
export function lastUsername(serverUrl: string): string {
  return readUsernames()[serverUrl] ?? '';
}

export function rememberUsername(serverUrl: string, username: string): void {
  try {
    globalThis.localStorage?.setItem(usernamesKey, JSON.stringify({ ...readUsernames(), [serverUrl]: username }));
  } catch {
    // Only a convenience: the field starts empty next time.
  }
}

export { externalStorage, forgetExternalStorage } from './externalStorage';
export const randomUUID = () => uuid.v4();
