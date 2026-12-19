import { CONFIG } from '../config';
import { apiAuth } from './adapters/apiAuth';
import { demoAuth } from './adapters/demoAuth';
import type { AuthAdapter } from './authTypes';
import { clearSession, readSession, writeSession, type Session } from './session';

const ADAPTERS: Record<typeof CONFIG.authProvider, AuthAdapter> = {
  demo: demoAuth,
  api: apiAuth,
};
const adapter = (): AuthAdapter => ADAPTERS[CONFIG.authProvider];

/** The seam between the UI and the backend. */
export const authService = {
  signIn: (credentials: Parameters<AuthAdapter['signIn']>[0]) => adapter().signIn(credentials),
  register: (details: Parameters<AuthAdapter['register']>[0]) => adapter().register(details),
  requestRecovery: (target: Parameters<AuthAdapter['requestRecovery']>[0]) => adapter().requestRecovery(target),
  verifyCode: (payload: Parameters<AuthAdapter['verifyCode']>[0]) => adapter().verifyCode(payload),
  resetPassword: (payload: Parameters<AuthAdapter['resetPassword']>[0]) => adapter().resetPassword(payload),
  signInWithGoogle: () => adapter().signInWithGoogle(),
  /** Makes a session returned by signIn the active one (and opens the app). */
  startSession: (session: Session) => writeSession(session),
  getSession: readSession,
  /** Ends the session. Theme and language preferences are not touched. */
  signOut: clearSession,
};
