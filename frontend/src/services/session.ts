/**
 * The browser-tab session. This is the only module that reads or writes the
 * session key. When storage is blocked the session lives in memory for the
 * lifetime of the page, so sign-in still works (it just will not survive a reload).
 */
const SESSION_KEY = 'chrok-session';

export interface Session {
  mode: 'demo' | 'user';
  startedAt: string;
  accessToken?: string;
}

let memorySession: Session | null = null;
let cachedStoredValue: string | null | undefined;
let cachedStoredSession: Session | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function readSession(): Session | null {
  try {
    const storedValue = sessionStorage.getItem(SESSION_KEY);
    if (storedValue === cachedStoredValue) return cachedStoredSession || memorySession;
    const value = JSON.parse(storedValue || 'null') as Session | null;
    cachedStoredValue = storedValue;
    cachedStoredSession = value && value.mode ? value : null;
    if (cachedStoredSession) return cachedStoredSession;
  } catch {
    /* fall through to the in-memory session */
  }
  return memorySession;
}

export function writeSession(session: Session): void {
  memorySession = session;
  try {
    const storedValue = JSON.stringify(session);
    sessionStorage.setItem(SESSION_KEY, storedValue);
    cachedStoredValue = storedValue;
    cachedStoredSession = session;
  } catch {
    /* in-memory session only */
  }
  notify();
}

export function clearSession(): void {
  memorySession = null;
  cachedStoredValue = null;
  cachedStoredSession = null;
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* nothing stored */
  }
  notify();
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
