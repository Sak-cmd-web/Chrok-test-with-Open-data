const DEFAULT_API_URL = import.meta.env.DEV
  ? 'http://localhost:8000'
  : 'https://chork-v2-production.up.railway.app';
const apiBaseUrl = (import.meta.env.VITE_API_URL || DEFAULT_API_URL).trim().replace(/\/+$/, '');

/**
 * Frontend configuration. Defaults to the local OpenData + Chrok API during
 * development (`http://localhost:8000`) and Railway in production
 * (override with VITE_API_URL if needed).
 */
export const CONFIG = {
  apiBaseUrl,
  authProvider: apiBaseUrl ? ('api' as const) : ('demo' as const),
};
