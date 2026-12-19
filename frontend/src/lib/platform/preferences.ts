/** Theme and language live in localStorage. Logout never touches them. */
export function getPreference(name: string, fallback: string): string {
  try {
    return localStorage.getItem(`chrok-${name}`) || fallback;
  } catch {
    return fallback;
  }
}

export function setPreference(name: string, value: string): void {
  try {
    localStorage.setItem(`chrok-${name}`, value);
  } catch {
    // Preferences are optional when storage is unavailable.
  }
}
