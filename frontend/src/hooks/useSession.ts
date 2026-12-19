import { useSyncExternalStore } from 'react';
import { readSession, subscribeSession, type Session } from '../services/session';

/** The current tab session, or null when signed out. */
export function useSession(): Session | null {
  return useSyncExternalStore(subscribeSession, readSession);
}
