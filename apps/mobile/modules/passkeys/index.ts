import type { PasskeyCredential, PasskeyOptions } from '@squirmy/contracts';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

type NativePasskeys = {
  isSupported(): boolean;
  register(domain: string, challenge: string, username: string, userId: string, excluded: string[]): Promise<PasskeyCredential | null>;
  authenticate(domain: string, challenge: string): Promise<PasskeyCredential | null>;
};

const native = Platform.OS === 'ios' && !Platform.isTV
  ? requireOptionalNativeModule<NativePasskeys>('SquirmyPasskeys')
  : null;

export const supportsPasskeys = () => native?.isSupported() === true;

export class PasskeyError extends Error {
  override name = 'PasskeyError';
}

function validateDomain(url: string, domain: unknown): string {
  const server = new URL(url);
  if (server.protocol !== 'https:' || server.port || server.hostname !== domain) {
    throw new PasskeyError('Connect to the server’s public HTTPS address to use passkeys.');
  }
  return domain;
}

async function run(request: () => Promise<PasskeyCredential | null>) {
  try {
    return await request();
  } catch (error) {
    throw new PasskeyError(error instanceof Error ? error.message : 'Couldn’t open the passkey prompt.');
  }
}

export function createPasskey(url: string, options: PasskeyOptions['options']) {
  const rp = options.rp as { id?: unknown } | undefined;
  const user = options.user as { id?: unknown; name?: unknown } | undefined;
  const domain = validateDomain(url, rp?.id);
  const { challenge } = options;
  if (!native || typeof challenge !== 'string' || typeof user?.id !== 'string' || typeof user.name !== 'string') {
    throw new PasskeyError('Couldn’t start passkey registration.');
  }
  const excluded = Array.isArray(options.excludeCredentials)
    ? options.excludeCredentials.flatMap(value => typeof value?.id === 'string' ? [value.id] : [])
    : [];
  const provider = native;
  const { id, name } = user;
  return run(() => provider.register(domain, challenge, name, id, excluded));
}

export function getPasskey(url: string, options: PasskeyOptions['options']) {
  const domain = validateDomain(url, options.rpId);
  const { challenge } = options;
  if (!native || typeof challenge !== 'string') throw new PasskeyError('Couldn’t start passkey sign-in.');
  const provider = native;
  return run(() => provider.authenticate(domain, challenge));
}
