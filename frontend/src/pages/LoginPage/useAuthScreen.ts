import { useEffect, useState } from 'react';

export const SCREENS = ['login', 'register', 'forgot', 'verify-email', 'verify-phone', 'reset'] as const;
export type ScreenName = (typeof SCREENS)[number];

const TITLES: Record<ScreenName, string> = {
  login: 'Sign In',
  register: 'Create Account',
  forgot: 'Recover Account',
  'verify-email': 'Verify Email',
  'verify-phone': 'Verify Phone',
  reset: 'Reset Password',
};

const fromHash = (): ScreenName | null => {
  const name = location.hash.slice(1);
  return (SCREENS as readonly string[]).includes(name) ? (name as ScreenName) : null;
};

/** Hash router: one screen at a time, with focus moved to its heading. */
export function useAuthScreen(): ScreenName {
  const [screen, setScreen] = useState<ScreenName>(fromHash() ?? 'login');

  useEffect(() => {
    const route = () => {
      const name = fromHash();
      if (name) setScreen(name);
      else location.hash = 'login';
    };
    addEventListener('hashchange', route);
    route();
    return () => removeEventListener('hashchange', route);
  }, []);

  useEffect(() => {
    document.title = `${TITLES[screen]} · Chrok`;
    const frame = requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-screen="${screen}"] h2`)?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [screen]);

  return screen;
}
