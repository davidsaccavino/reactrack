// The paywall's build switch. It is off unless the build sets VITE_PAYWALL=on,
// for example `VITE_PAYWALL=on npm run android:build`. With it off, every
// feature is unlocked, the price screen can't be reached and nothing about
// the paywall is read or written, so the app behaves exactly as before.

/** Whether a VITE_PAYWALL value turns the paywall on. Only "on", "true" or "1" do. */
export function paywallFlag(value: string | undefined): boolean {
  return ['on', 'true', '1'].includes((value ?? '').trim().toLowerCase());
}

// import.meta.env is undefined outside Vite (the tests run under tsx).
export const PAYWALL_ENABLED: boolean = paywallFlag(import.meta.env?.VITE_PAYWALL);
