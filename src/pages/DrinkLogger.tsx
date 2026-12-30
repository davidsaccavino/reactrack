import { useEffect, useRef, useState } from 'react';
import { db, noteUserWrite } from '../db';
import { fmtTime } from '../hooks';
import { loadFoods, type FoodIndex } from '../lib/foods';
import { DRINKS, MIXERS, drinkFood, drinkMeal, drinkName } from '../lib/drinks';
import { celebrate, haptic } from '../lib/feel';
import Icon from '../components/Icon';

const COUNTS = [1, 2, 3, 4];

/**
 * Log a drink in two or three taps: what it was, a mixer for a spirit, and
 * how many. Each is a food from the bundled list (lib/drinks.ts), and a spirit
 * and its mixer are two entries, each with its own groups.
 */
export function DrinkLogger({ time, onDone }: { time: () => number; onDone: () => void }) {
  const [index, setIndex] = useState<FoodIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drink, setDrink] = useState<string | null>(null);
  const [mixer, setMixer] = useState<string | null>(null);
  const [count, setCount] = useState(1);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    loadFoods().then(setIndex, e => setLoadError(String(e instanceof Error ? e.message : e)));
  }, []);

  if (loadError) return null; // the food list couldn't be opened: the meal options below still work
  const drinks = index ? DRINKS.filter(d => drinkFood(index, d)) : [];
  const mixers = index ? MIXERS.filter(d => drinkFood(index, d)) : [];
  const def = drinks.find(d => d.key === drink);
  const mix = def?.kind === 'spirit' ? mixers.find(d => d.key === mixer) : undefined;

  const log = async () => {
    if (!index || !def) return;
    const t = time();
    const name = drinkName(def, mix);
    const entries = [drinkMeal(drinkFood(index, def)!, def, count, t, mix ? `${def.label} (with ${mix.label.toLowerCase()})` : name)];
    if (mix) entries.push(drinkMeal(drinkFood(index, mix)!, mix, count, t, `${mix.label} (mixer)`));
    const ids = await db.eats.bulkAdd(entries, { allKeys: true }) as number[];
    await noteUserWrite();
    celebrate(btn.current, `Logged ${count > 1 ? `${count} × ` : ''}${name} at ${fmtTime(t)}`,
      async () => { await db.eats.bulkDelete(ids); await noteUserWrite(); });
    setDrink(null); setMixer(null); setCount(1);
    setTimeout(onDone, 750);
  };

  const pick = (key: string) => { haptic(); setDrink(d => (d === key ? null : key)); setMixer(null); };

  return (
    <div className="card drink-logger">
      <div className="card-head">
        <span className="card-icon meal"><Icon name="meal" size={20} /></span>
        <h3>A drink</h3>
      </div>
      {!index ? <div className="muted small">Loading drinks…</div> : <>
        <div className="chips">
          {drinks.map(d => (
            <button key={d.key} className={`chip${drink === d.key ? ' sel meal' : ''}`} aria-pressed={drink === d.key} onClick={() => pick(d.key)}>
              {drink === d.key && <Icon name="check" size={14} />}{d.label}
            </button>
          ))}
        </div>
        {def?.kind === 'spirit' && <>
          <div className="field-label">Mixed with</div>
          <div className="chips">
            <button className={`chip${!mix ? ' sel meal' : ''}`} aria-pressed={!mix} onClick={() => { haptic(); setMixer(null); }}>
              {!mix && <Icon name="check" size={14} />}Nothing
            </button>
            {mixers.map(m => (
              <button key={m.key} className={`chip${mix?.key === m.key ? ' sel meal' : ''}`} aria-pressed={mix?.key === m.key}
                onClick={() => { haptic(); setMixer(m.key); }}>
                {mix?.key === m.key && <Icon name="check" size={14} />}{m.label}
              </button>
            ))}
          </div>
        </>}
        {def && <>
          <div className="field-label">How many? One is a {def.unit.replace(/ \(/, ', ').replace(/\)$/, '')}{mix ? ` with ${mix.flOz} fl oz of ${mix.label.toLowerCase()}` : ''}</div>
          <div className="chips">
            {COUNTS.map(n => (
              <button key={n} className={`chip${count === n ? ' sel' : ''}`} aria-pressed={count === n} onClick={() => { haptic(); setCount(n); }}>{n}</button>
            ))}
          </div>
          <button ref={btn} className="primary" onClick={log}>
            Log {count > 1 ? `${count} × ` : ''}{drinkName(def, mix).toLowerCase()}
          </button>
        </>}
        <div className="muted small" style={{ marginTop: 8 }}>
          {def?.kind === 'spirit' && !mix
            ? <>Spirits are distilled, so they carry no gluten. A mixer counts as a food of its own.</>
            : <>A drink counts like a food for what's in the glass, such as gluten in beer, histamine and sulfites in
                wine, or apple sugars in cider. The alcohol itself counts once, as a day with alcohol.</>}
        </div>
      </>}
    </div>
  );
}
