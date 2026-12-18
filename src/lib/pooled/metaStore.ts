import { getMeta, setMeta } from '../../db';
import type { MetaStore } from './sharing';

/** The app's own key-value table, for the sharing state. */
export const metaStore: MetaStore = { get: k => getMeta(k), set: (k, v) => setMeta(k, v) };
