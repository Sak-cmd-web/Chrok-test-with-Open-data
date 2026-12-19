import { CONFIG } from '../../config';
import type { AuthAdapter, AuthResult } from '../authTypes';

async function postJson<T extends AuthResult>(path: string, body: unknown): Promise<T> {
  try {
    const res = await fetch(`${CONFIG.apiBaseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await res.json()) as T;
  } catch {
    return { ok: false, code: 'network_error' } as T;
  }
}

/** Live backend auth adapter talking to the FastAPI + Rust PyO3 API. */
export const apiAuth: AuthAdapter = {
  async signIn(credentials) {
    const data = await postJson<AuthResult & { access_token?: string }>('/auth/login', credentials);
    if (data.ok) {
      return {
        ok: true,
        session: {
          mode: 'user',
          startedAt: new Date().toISOString(),
          ...(data.access_token ? { accessToken: data.access_token } : {}),
        },
      };
    }
    return { ok: false, code: data.code || 'invalid_credentials' };
  },
  async register(details) {
    const data = await postJson<AuthResult & { access_token?: string }>('/auth/register', {
      full_name: details.fullName,
      username: details.username,
      email: details.email,
      phone: details.phone,
      password: details.password,
    });
    if (data.ok) {
      return {
        ok: true,
        session: {
          mode: 'user',
          startedAt: new Date().toISOString(),
          ...(data.access_token ? { accessToken: data.access_token } : {}),
        },
      };
    }
    return { ok: false, code: data.code || 'registration_failed' };
  },
  async requestRecovery(target) {
    return postJson('/auth/recover', target);
  },
  async verifyCode(payload) {
    const data = await postJson<AuthResult & { reset_token?: string }>('/auth/verify', {
      code: payload.code,
      target: payload.target ?? '',
    });
    return {
      ok: Boolean(data.ok),
      code: data.code,
      resetToken: data.reset_token,
    };
  },
  async resetPassword(payload) {
    return postJson('/auth/reset', {
      secret: payload.secret,
      reset_token: payload.resetToken ?? '',
    });
  },
  async signInWithGoogle() {
    return { ok: false, code: 'backend_required' };
  },
};
