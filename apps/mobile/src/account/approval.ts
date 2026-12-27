import type { SquirmySocket } from '@squirmy/client-core/socket';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { io } from 'socket.io-client';
import { socketTransports } from '../data/nativeSocket';
import { useAccount } from './AccountProvider';
import { socketAddress } from './address';

/**
 * While the account waits for approval: a socket of its own, apart from the app's (which carries
 * the session, devices and library, none of which a waiting account has). The server tells it
 * when the admin approves the account, or changes their message, and then closes it; either way
 * the screen asks who is signed in, and an approved account opens the app.
 */
export function useApprovalSocket() {
  const { state } = useAccount();
  const queryClient = useQueryClient();
  const serverUrl = state.status === 'pending' ? state.server.url : null;
  const token = state.status === 'pending' ? state.token : null;
  useEffect(() => {
    if (!serverUrl || !token) return;
    const { origin, path } = socketAddress(serverUrl);
    const socket: SquirmySocket = io(origin, {
      path, auth: { token }, transports: socketTransports() ?? ['websocket', 'polling'], tryAllTransports: true,
    });
    const recheck = () => void queryClient.invalidateQueries({ queryKey: queryKeys.me() });
    socket.on('invalidate', ({ keys }) => {
      for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
    });
    // Approval closes the socket; so does a session that ended. Asking `me` tells them apart.
    socket.on('disconnect', reason => {
      if (reason !== 'io server disconnect') return;
      recheck();
      socket.connect();
    });
    // Whatever happened while the phone slept or the app was away.
    const app = AppState.addEventListener('change', status => {
      if (status !== 'active') return;
      recheck();
      if (!socket.connected) socket.connect();
    });
    return () => {
      app.remove();
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [queryClient, serverUrl, token]);
}
