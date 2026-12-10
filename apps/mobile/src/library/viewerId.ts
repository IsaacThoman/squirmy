import { useAccount } from '../account/AccountProvider';

/** The signed-in user's id, or null: what tells the viewer's own playlists from others'. */
export function useViewerId(): string | null {
  const { state } = useAccount();
  return state.status === 'signedIn' ? state.user.id : null;
}
