import { useRouter } from 'expo-router';
import { AddAccountProvider } from '../src/account/AccountProvider';
import { ConnectScreen } from '../src/account/AuthScreens';
import { closeSheet } from '../src/closeSheet';

export { PageError as ErrorBoundary } from '../src/ScreenError';

export default function AddAccount() {
  const router = useRouter();
  return <AddAccountProvider close={() => closeSheet(router)}><ConnectScreen /></AddAccountProvider>;
}
