/** Service-worker registration. */
export function setupPwa(): void {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}
