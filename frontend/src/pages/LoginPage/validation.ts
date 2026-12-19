export const emailOK = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
export const phoneDigits = (value: string) => value.replace(/[^\d]/g, '').replace(/^0/, '');
export const phoneOK = (value: string) => /^\d{8,10}$/.test(phoneDigits(value));

export const PASSWORD_RULES = [
  { id: 'length', label: '8+ characters', test: (value: string) => value.length >= 8 },
  { id: 'upper', label: 'Uppercase', test: (value: string) => /[A-Z]/.test(value) },
  { id: 'lower', label: 'Lowercase', test: (value: string) => /[a-z]/.test(value) },
  { id: 'number', label: 'Number', test: (value: string) => /\d/.test(value) },
  { id: 'symbol', label: 'Special symbol', test: (value: string) => /[!@#$%^&*]/.test(value) },
] as const;

export const passwordOK = (value: string) => PASSWORD_RULES.every((rule) => rule.test(value));

export type StrengthLevel = '' | 'weak' | 'medium' | 'strong';

export function strengthOf(value: string): StrengthLevel {
  if (!value) return '';
  const met = PASSWORD_RULES.filter((rule) => rule.test(value)).length;
  return met <= 2 ? 'weak' : met <= 4 ? 'medium' : 'strong';
}

export const MESSAGES = {
  email: 'Enter a valid email address.',
  phone: 'Enter a valid Cambodian phone number.',
  password: 'Enter your password.',
  strongPassword: 'Meet all five password requirements.',
  mismatch: 'Passwords must match.',
  match: 'Passwords match.',
} as const;

/** Result of checking one field: an error, or an optional positive hint. */
export interface Check {
  error: string;
  hint?: string;
}

export function confirmCheck(confirm: string, password: string): Check {
  const same = Boolean(confirm) && confirm === password;
  return { error: same ? '' : MESSAGES.mismatch, hint: same ? MESSAGES.match : '' };
}
