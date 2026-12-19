import type { AuthAdapter, AuthResult } from '../authTypes';

const BACKEND_REQUIRED: AuthResult = { ok: false, code: 'backend_required' };

/**
 * Frontend-only authentication used until a backend exists.
 * Sign-in succeeds after the form's own validation; the identifier and password
 * are never stored, logged, or compared. The adapter only returns a session;
 * authService decides when it becomes the active one. Everything else reports that a backend
 * is required, exactly as the prototype did.
 */
export const demoAuth: AuthAdapter = {
  async signIn() {
    return { ok: true, session: { mode: 'demo' as const, startedAt: new Date().toISOString() } };
  },
  async register() {
    return BACKEND_REQUIRED;
  },
  async requestRecovery() {
    return { ok: true };
  },
  async verifyCode() {
    return { ok: true };
  },
  async resetPassword() {
    return { ok: true };
  },
  async signInWithGoogle() {
    return BACKEND_REQUIRED;
  },
};
