import type { Session } from './session';

export interface AuthResult {
  ok: boolean;
  /** 'backend_required' while only the demo adapter exists. */
  code?: string;
  session?: Session;
  resetToken?: string;
}

export interface SignInCredentials {
  method: 'email' | 'phone';
  identifier: string;
  secret: string;
}

export interface RegisterDetails {
  fullName?: string;
  username?: string;
  email: string;
  phone: string;
  password?: string;
}

/** What a real backend adapter must implement. */
export interface AuthAdapter {
  signIn(credentials: SignInCredentials): Promise<AuthResult>;
  register(details: RegisterDetails): Promise<AuthResult>;
  requestRecovery(target: { method: 'email' | 'phone'; target: string }): Promise<AuthResult>;
  verifyCode(payload: { code: string; target?: string }): Promise<AuthResult>;
  resetPassword(payload: { secret: string; resetToken?: string }): Promise<AuthResult>;
  signInWithGoogle(): Promise<AuthResult>;
}
