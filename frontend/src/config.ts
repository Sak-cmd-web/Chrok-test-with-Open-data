const DEFAULT_API_URL = 'http://localhost:8000';
const apiBaseUrl = (import.meta.env.VITE_API_URL || DEFAULT_API_URL).trim().replace(/\/+$/, '');

/**
 * Frontend configuration. Connects to the OpenData-powered Chrok API
 * (`http://localhost:8000` by default, or override with VITE_API_URL).
 */
export const CONFIG = {
  apiBaseUrl,
  authProvider: apiBaseUrl ? ('api' as const) : ('demo' as const),
};
