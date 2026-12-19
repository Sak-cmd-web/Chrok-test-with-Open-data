import type { Lang, Named } from '../types';
import { en } from './en';
import type { Copy } from './en';
import { km } from './km';

export type { Copy };

const CATALOGS: Record<Lang, Copy> = { en, km };

export const copyFor = (lang: Lang): Copy => CATALOGS[lang === 'km' ? 'km' : 'en'];

/** Display name of a place, shelter, or flood spot in the active language. */
export const nameOf = (lang: Lang, record: Named): string => (lang === 'km' ? record.k : record.n);

export function formatDistance(lang: Lang, meters: number): string {
  const copy = copyFor(lang);
  return meters < 1000
    ? `${Math.max(10, Math.round(meters / 10) * 10)} ${copy.m}`
    : `${(meters / 1000).toFixed(1)} ${copy.km}`;
}

export function clockText(lang: Lang, minutesFromNow: number): string {
  const date = new Date(Date.now() + minutesFromNow * 60000);
  return date.toLocaleTimeString(lang === 'km' ? 'km-KH' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
}
