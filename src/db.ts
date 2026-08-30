import Dexie, { type EntityTable } from 'dexie';
import type { Product, EatEvent, ReactionEvent } from './types';

export const db = new Dexie('reactrack') as Dexie & {
  products: EntityTable<Product, 'barcode'>;
  eats: EntityTable<EatEvent, 'id'>;
  reactions: EntityTable<ReactionEvent, 'id'>;
};

db.version(1).stores({
  products: 'barcode, name, fetchedAt',
  eats: '++id, barcode, timestamp',
  reactions: '++id, timestamp, symptom',
});

export interface ExportBundle {
  version: 1;
  exportedAt: number;
  products: Product[];
  eats: EatEvent[];
  reactions: ReactionEvent[];
}

export async function exportAll(): Promise<ExportBundle> {
  const [products, eats, reactions] = await Promise.all([
    db.products.toArray(), db.eats.toArray(), db.reactions.toArray(),
  ]);
  return { version: 1, exportedAt: Date.now(), products, eats, reactions };
}

export async function importAll(bundle: ExportBundle, mode: 'merge' | 'replace') {
  if (bundle.version !== 1) throw new Error('Unknown export version');
  await db.transaction('rw', db.products, db.eats, db.reactions, async () => {
    if (mode === 'replace') {
      await Promise.all([db.products.clear(), db.eats.clear(), db.reactions.clear()]);
    }
    await db.products.bulkPut(bundle.products);
    // strip ids on merge so autoincrement assigns fresh ones (avoids collisions)
    const eats = mode === 'merge' ? bundle.eats.map(({ id: _id, ...e }) => e as EatEvent) : bundle.eats;
    const reactions = mode === 'merge' ? bundle.reactions.map(({ id: _id, ...r }) => r as ReactionEvent) : bundle.reactions;
    await db.eats.bulkPut(eats);
    await db.reactions.bulkPut(reactions);
  });
}
