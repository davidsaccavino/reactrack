// Ask the browser not to evict our IndexedDB data under storage pressure.
// Safari in particular clears script-writable storage for sites that
// haven't been visited in 7 days unless the app is installed or the data
// is marked persistent. Not every browser grants this; the Settings page
// shows the result and the backup reminder covers the rest.

export type PersistState = 'persisted' | 'not-persisted' | 'unsupported';

export async function persistState(): Promise<PersistState> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persisted) return 'unsupported';
  return (await navigator.storage.persisted()) ? 'persisted' : 'not-persisted';
}

let asked = false;
/** Request persistence once per session; harmless to call often. */
export async function requestPersistence(): Promise<PersistState> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return 'unsupported';
  if (await navigator.storage.persisted()) return 'persisted';
  if (asked) return 'not-persisted';
  asked = true;
  try {
    return (await navigator.storage.persist()) ? 'persisted' : 'not-persisted';
  } catch {
    return 'not-persisted';
  }
}
