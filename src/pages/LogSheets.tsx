import { useRef, useState } from 'react';
import { db, noteUserWrite } from '../db';
import {
  CLASS_LABEL, CUSTOM_KINDS, ONSET_ORDER, ONSET_PRESETS, SYMPTOMS, classOf, symptomDef,
  type OnsetPreset, type SymptomClass, type SymptomId, type PortionSize, type StoolForm,
} from '../types';
import { saveCustomSymptoms } from '../db';
import { makeCustomSymptom, MAX_LABEL } from '../lib/customSymptoms';
import { nightHours } from '../lib/inference';
import { STOOL_FORMS } from '../lib/stool';
import StoolPicture from '../components/StoolPicture';
import { useEats, useKnownAllergies, useNutrition, useCustomSymptoms, useSleepTimes, fmtTime, toLocalInput, fromLocalInput, eatDetail } from '../hooks';
import { COMMON_ALLERGIES, COMMON_SENSITIVITIES, groupName } from '../lib/allergies';
import { exposuresForPortion } from '../lib/off';
import { celebrate, haptic } from '../lib/feel';
import { undoAdd } from '../lib/checkin';
import Icon from '../components/Icon';
import { CLASS_ICON } from './InsightsPage';
import { QuickAdd } from './NutritionCards';
import { FoodSearch } from './FoodSearch';
import { levelFeatures, type LogLevel } from '../lib/logLevel';

const clampNow = (t: number) => (Number.isFinite(t) ? Math.min(t, Date.now()) : Date.now());
const MIN = 60_000;

export type When = { ago: number } | { at: string };
const NOW: When = { ago: 0 };

/** "When?" as one tap: now, a little while ago, or a picked time. */
function WhenPicker({ value, onChange, label }: { value: When; onChange: (w: When) => void; label: string }) {
  const options: [string, number][] = [['Now', 0], ['30 min ago', 30], ['1 h ago', 60], ['2 h ago', 120], ['4 h ago', 240]];
  const custom = 'at' in value;
  return <>
    <div className="field-label">{label}</div>
    <div className="when-chips">
      {options.map(([text, ago]) => (
        <button key={text} className={`chip${!custom && value.ago === ago ? ' sel' : ''}`}
          onClick={() => { haptic(); onChange({ ago }); }}>{text}</button>
      ))}
      <button className={`chip${custom ? ' sel' : ''}`}
        onClick={() => { haptic(); if (!custom) onChange({ at: toLocalInput(Date.now()) }); }}>
        <Icon name="clock" size={16} />Pick a time
      </button>
    </div>
    {custom && (
      <input type="datetime-local" value={value.at} max={toLocalInput(Date.now())} style={{ marginBottom: 14 }}
        onChange={e => onChange({ at: e.target.value })} />
    )}
  </>;
}

/** Leftovers: how many days before eating it was cooked (0 = fresh). */
function CookedPicker({ value, onChange }: { value: number; onChange: (d: number) => void }) {
  const options: [string, number][] = [['Freshly made', 0], ['Yesterday', 1], ['2 days ago', 2], ['3+ days ago', 3]];
  return <>
    <div className="field-label">When was it cooked?</div>
    <div className="when-chips">
      {options.map(([text, d]) => (
        <button key={text} className={`chip${value === d ? ' sel' : ''}`} onClick={() => { haptic(); onChange(d); }}>{text}</button>
      ))}
    </div>
    {value > 0 && (
      <div className="muted small" style={{ marginTop: -6, marginBottom: 14 }}>
        Counted as leftovers{value >= 2 ? ', and as histamine-rich food, since histamine can build up in cooked food kept for days' : ''}.
      </div>
    )}
  </>;
}

/** When food eaten at t was cooked, for leftovers `days` old (undefined when fresh). */
const cookedFor = (t: number, days: number) => (days > 0 ? t - days * 24 * 60 * MIN : undefined);

const whenToTime = (w: When): number =>
  'at' in w ? clampNow(fromLocalInput(w.at)) : Date.now() - w.ago * MIN;

const SEVERITY: { v: 1 | 2 | 3; label: string; size: number }[] = [
  { v: 1, label: 'Mild', size: 16 }, { v: 2, label: 'Moderate', size: 28 }, { v: 3, label: 'Severe', size: 42 },
];

/** Log a symptom, or a bowel movement, in two or three taps. */
export function SymptomSheet({ onDone, start, level }: { onDone: () => void; start?: 'symptom' | 'bowel'; level?: LogLevel }) {
  // the bowel log is part of the Full level only
  const bowel = levelFeatures(level).bowelLog;
  const [kind, setKind] = useState<'symptom' | 'bowel'>(start ?? 'symptom');
  if (!bowel) return <SymptomForm onDone={onDone} />;
  return <>
    <div className="seg" role="tablist" aria-label="What to log">
      <button role="tab" aria-selected={kind === 'symptom'} className={kind === 'symptom' ? 'sel' : ''}
        onClick={() => { haptic(); setKind('symptom'); }}>Symptom</button>
      <button role="tab" aria-selected={kind === 'bowel'} className={kind === 'bowel' ? 'sel' : ''}
        onClick={() => { haptic(); setKind('bowel'); }}>Bowel movement</button>
    </div>
    {kind === 'symptom' ? <SymptomForm onDone={onDone} /> : <BowelForm onDone={onDone} />}
  </>;
}

/** Stool form, a rush, and when. Hard and loose ones count as gut symptoms. */
function BowelForm({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState<StoolForm | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [when, setWhen] = useState<When>(NOW);
  const [notes, setNotes] = useState('');
  const [done, setDone] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);

  const save = async () => {
    if (!form || done) return;
    const id = await db.bowels.add({
      timestamp: whenToTime(when), form, ...(urgent ? { urgent: true } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    });
    await noteUserWrite();
    setDone(true);
    celebrate(btn.current, 'Bowel movement logged', undoAdd('bowels', id));
    setTimeout(onDone, 750);
  };

  return (
    <div>
      <div className="field-label">What was it like?</div>
      <div className="muted small" style={{ marginBottom: 8 }}>The 7 types of the Bristol stool scale, from hardest to most watery.</div>
      <div className="stool-list" role="radiogroup" aria-label="Stool form">
        {STOOL_FORMS.map(f => (
          <button key={f.form} role="radio" aria-checked={form === f.form}
            className={`stool-opt ${f.hint}${form === f.form ? ' sel' : ''}`}
            onClick={() => { haptic(); setForm(f.form); }}>
            <span className="stool-n">{f.form}</span>
            <StoolPicture form={f.form} />
            <span className="stool-label">{f.label}</span>
            <span className="stool-hint">{f.hint}</span>
          </button>
        ))}
      </div>
      <label className="check-row" style={{ marginBottom: 12, minHeight: 44 }}>
        <input type="checkbox" checked={urgent} onChange={e => setUrgent(e.target.checked)} />
        <span>Had to rush</span>
      </label>
      <WhenPicker label="When?" value={when} onChange={setWhen} />
      <label className="field">Notes (optional)
        <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="pain, straining, anything unusual" />
      </label>
      <div className="muted small" style={{ marginBottom: 12 }}>
        Hard (1 and 2) and loose (6 and 7) ones count as gut symptoms when ReacTrack looks for links. Typical ones are kept for your own record.
      </div>
      <button ref={btn} className={`primary${done ? ' done' : ''}`} disabled={!form} onClick={save}>
        {done ? <><span className="check-pop"><Icon name="check" /></span>Logged</> : 'Save bowel movement'}
      </button>
    </div>
  );
}

function SymptomForm({ onDone }: { onDone: () => void }) {
  const custom = useCustomSymptoms();
  const sleep = useSleepTimes();
  const [symptom, setSymptom] = useState<SymptomId | null>(null);
  const [severity, setSeverity] = useState<1 | 2 | 3>(2);
  const [when, setWhen] = useState<When>(NOW);
  const [overnight, setOvernight] = useState(false);
  const [notes, setNotes] = useState('');
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);

  const save = async () => {
    if (!symptom || done) return;
    const id = await db.reactions.add({
      timestamp: whenToTime(when), symptom, severity, notes: notes.trim() || undefined, ...(overnight ? { overnight: true } : {}),
    });
    await noteUserWrite();
    setDone(true);
    celebrate(btn.current, 'Symptom logged', undoAdd('reactions', id));
    setTimeout(onDone, 750);
  };

  // the built-in symptoms, the person's own before "Other"
  const mine = (custom ?? []).filter(c => !c.hidden).map(c => ({ key: c.key as SymptomId, label: c.label }));
  const tiles = [...SYMPTOMS.slice(0, -1), ...mine, SYMPTOMS[SYMPTOMS.length - 1]];
  const def = symptom ? symptomDef(symptom) : null;
  const ownSel = symptom && custom?.find(c => c.key === symptom);
  const night = overnight ? nightHours(sleep ?? undefined) : 0;
  const hide = async () => {
    if (!ownSel || !custom) return;
    await saveCustomSymptoms(custom.map(c => (c.key === ownSel.key ? { ...c, hidden: true } : c)));
    setSymptom(null);
  };
  return (
    <div>
      <div className="field-label">What do you feel?</div>
      <div className="tile-grid">
        {tiles.map(s => (
          <button key={s.key} className={`tile ${classOf(s.key)}${symptom === s.key ? ' sel' : ''}`}
            onClick={() => { haptic(); setSymptom(s.key); setAdding(false); }}>
            <span className="tile-ico"><Icon name={CLASS_ICON[classOf(s.key)]} size={24} /></span>
            {s.label}
          </button>
        ))}
        <button className={`tile other${adding ? ' sel' : ''}`} onClick={() => { haptic(); setAdding(a => !a); }} aria-expanded={adding}>
          <span className="tile-ico"><Icon name="log" size={24} /></span>
          Add your own
        </button>
      </div>
      {adding && custom && (
        <AddSymptom existing={custom} onAdded={key => { setSymptom(key); setAdding(false); }} onCancel={() => setAdding(false)} />
      )}
      {ownSel && (
        <div className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
          Compared with your other {CLASS_LABEL[ownSel.kind]}, starting {ONSET_PRESETS[ownSel.onset].label.toLowerCase()} after eating.{' '}
          <button className="text" style={{ padding: 0, fontSize: 'inherit' }} onClick={hide}>Take it off this list</button>
        </div>
      )}
      <div className="field-label">How strong?</div>
      <div className="intensity">
        {SEVERITY.map(s => (
          <button key={s.v} className={severity === s.v ? 'sel' : ''} onClick={() => { haptic(); setSeverity(s.v); }}>
            <span className="dot" style={{ width: s.size, height: s.size }} />{s.label}
          </button>
        ))}
      </div>
      <WhenPicker label={overnight ? 'When did you notice it?' : 'When did it start?'} value={when} onChange={setWhen} />
      <div className="chips" style={{ marginTop: -4 }}>
        <button className={`chip${overnight ? ' sel' : ''}`} aria-pressed={overnight} onClick={() => { haptic(); setOvernight(o => !o); }}>
          {overnight && <Icon name="check" size={14} />}I woke up with it
        </button>
      </div>
      {def && <LookbackBar window={[def.windowHours[0], def.windowHours[1] + night]} />}
      <label className="field">Notes (optional)
        <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="anything unusual" />
      </label>
      <button ref={btn} className={`primary${done ? ' done' : ''}`} disabled={!symptom} onClick={save}>
        {done ? <><span className="check-pop"><Icon name="check" /></span>Logged</> : 'Save symptom'}
      </button>
    </div>
  );
}

const KIND_WORD: Record<SymptomClass, string> = { gi: 'Gut', skin: 'Skin', neuro: 'Head or energy', other: 'Something else', hard: 'Hard stools' };

/** A symptom of the person's own: its name, the kind it is compared with, and how soon it starts. */
function AddSymptom({ existing, onAdded, onCancel }: {
  existing: import('../types').CustomSymptom[]; onAdded: (key: SymptomId) => void; onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<SymptomClass>('gi');
  const [onset, setOnset] = useState<OnsetPreset>('hours');
  const [taken, setTaken] = useState(false);
  const add = async () => {
    // a hidden one with the same name comes back rather than being added twice
    const back = existing.find(c => c.hidden && c.label.trim().toLowerCase() === name.trim().toLowerCase());
    if (back) {
      await saveCustomSymptoms(existing.map(c => (c.key === back.key ? { ...c, hidden: false, kind, onset } : c)));
      onAdded(back.key);
      return;
    }
    const c = makeCustomSymptom(name, kind, onset, existing);
    if (!c) { setTaken(true); return; }
    await saveCustomSymptoms([...existing, c]);
    onAdded(c.key);
  };
  return (
    <div className="card flat" style={{ padding: '12px 14px', marginBottom: 14 }}>
      <label className="field">Name
        <input value={name} maxLength={MAX_LABEL} onChange={e => { setName(e.target.value); setTaken(false); }} placeholder="e.g. joint pain, brain fog" />
      </label>
      {taken && <div className="muted small" style={{ marginTop: -8, marginBottom: 10 }}>That's already on the list.</div>}
      <div className="field-label">What kind of symptom is it?</div>
      <div className="chips">
        {CUSTOM_KINDS.map(k => (
          <button key={k} className={`chip${kind === k ? ' sel' : ''}`} aria-pressed={kind === k} onClick={() => { haptic(); setKind(k); }}>{KIND_WORD[k]}</button>
        ))}
      </div>
      <div className="field-label">How soon after eating does it usually start?</div>
      <div className="chips">
        {ONSET_ORDER.map(o => (
          <button key={o} className={`chip${onset === o ? ' sel' : ''}`} aria-pressed={onset === o} onClick={() => { haptic(); setOnset(o); }}>{ONSET_PRESETS[o].label}</button>
        ))}
      </div>
      <div className="muted small" style={{ marginBottom: 10 }}>
        ReacTrack looks for foods linked to it together with your other {CLASS_LABEL[kind]}.
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="primary" disabled={!name.trim()} onClick={add}>Add symptom</button>
        <button className="tonal" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** The hours before a symptom whose meals it's linked to, as a shaded bar. */
function LookbackBar({ window: [w0, w1] }: { window: [number, number] }) {
  const span = w1 > 24 ? Math.ceil(w1 / 24) * 24 : 24;
  const pos = (h: number) => `${(1 - h / span) * 100}%`;
  const fmt = (h: number) => h < 1 ? `${Math.round(h * 60)} min` : `${h} h`;
  return (
    <div className="card flat" style={{ padding: '12px 14px', marginTop: -2 }}>
      <div className="muted small" style={{ marginBottom: 8 }}>Linked to food eaten {fmt(w0)} to {fmt(w1)} before</div>
      <div style={{ position: 'relative', height: 18, borderRadius: 9, background: 'var(--faint)' }}>
        <div style={{
          position: 'absolute', top: 0, bottom: 0, left: pos(w1), right: `calc(100% - ${pos(w0)})`, borderRadius: 9,
          background: 'linear-gradient(90deg, var(--meal-soft), var(--meal))', transition: 'left 0.6s, right 0.6s',
        }} />
        <div style={{ position: 'absolute', right: -2, top: -3, width: 24, height: 24, borderRadius: 12, background: 'var(--symptom)', boxShadow: '0 0 0 3px var(--glass-strong)' }} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--muted)', marginTop: 4 }}>
        <span>{span} h before</span><span>symptom</span>
      </div>
    </div>
  );
}

/** Log a meal you didn't scan: one tap to repeat a recent one, or a quick log. */
export function MealSheet({ onDone, onScan, nutrition, level }: {
  onDone: () => void; onScan: () => void; nutrition?: boolean; level?: LogLevel;
}) {
  const feats = levelFeatures(level);
  const eats = useEats();
  const allergies = useKnownAllergies();
  const nutritionSettings = useNutrition();
  const [when, setWhen] = useState<When>(NOW);
  const [logged, setLogged] = useState<Set<number>>(new Set());
  const [mealNote, setMealNote] = useState('');
  const [place, setPlace] = useState<'home' | 'out'>('home');
  const [picked, setPicked] = useState<string[]>([]);
  const [listedAll, setListedAll] = useState(false); // "none of the other foods were in it"
  const [size, setSize] = useState<PortionSize>('normal');
  const [moreChips, setMoreChips] = useState(false);
  const [cookedDays, setCookedDays] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  // the person's own allergies and sensitivities first, then the common ones
  const firstChips = [...new Set([
    ...(allergies ?? []).map(a => a.group).filter((g): g is string => !!g),
    ...COMMON_ALLERGIES,
  ])];
  const chipGroups = moreChips
    ? [...new Set([...firstChips, ...COMMON_SENSITIVITIES])]
    : [...new Set([...firstChips, ...picked])];

  const relog = async (eatId: number, el: HTMLElement) => {
    const e = eats?.find(x => x.id === eatId);
    if (!e) return;
    const t = whenToTime(when);
    const product = await db.products.get(e.barcode);
    const id = await db.eats.add({
      barcode: e.barcode, productName: e.productName, timestamp: t,
      portionGrams: e.portionGrams, unscanned: e.unscanned || undefined,
      quick: e.quick || undefined, absent: e.absent, nutrition: e.nutrition, size: e.size, food: e.food,
      exposures: product && !e.unscanned && !e.quick ? exposuresForPortion(product, e.portionGrams) : e.exposures,
      cookedAt: cookedFor(t, cookedDays),
    });
    await noteUserWrite();
    setLogged(s => new Set(s).add(eatId));
    celebrate(el, `Logged ${e.productName} at ${fmtTime(t)}`, async () => {
      await undoAdd('eats', id)();
      setLogged(s => { const n = new Set(s); n.delete(eatId); return n; });
    });
  };

  // With nothing ticked, a meal's ingredients are unknown: it never counts as
  // exposed or unexposed, but takes its share of the blame for a symptom that
  // follows it. A quick log names the foods the person knows were in it (no
  // amounts); with "nothing else" ticked, the other foods on the list count as
  // known to be absent.
  const logMeal = async () => {
    const t = whenToTime(when);
    const name = mealNote.trim() || (place === 'out' ? 'Meal out' : 'Home-cooked meal');
    let id: number | undefined;
    if (picked.length) {
      id = await db.eats.add({
        barcode: 'quick', productName: name, timestamp: t, portionGrams: 0,
        exposures: Object.fromEntries(picked.map(g => [g, 1])), quick: true,
        absent: listedAll && feats.noneOfTheOthers ? chipGroups.filter(g => !picked.includes(g)) : undefined,
        size, cookedAt: cookedFor(t, cookedDays),
      });
    } else {
      id = await db.eats.add({
        barcode: 'unscanned', productName: name,
        timestamp: t, portionGrams: 0, exposures: {}, unscanned: true,
      });
    }
    await noteUserWrite();
    celebrate(btn.current, `Logged ${name} at ${fmtTime(t)}`, undoAdd('eats', id));
    setMealNote(''); setPicked([]); setListedAll(false); setSize('normal'); setCookedDays(0);
    setTimeout(onDone, 750);
  };
  const toggle = (g: string) => { haptic(); setPicked(x => x.includes(g) ? x.filter(y => y !== g) : [...x, g]); };

  // recent foods, each once (the newest log of it)
  const recent: NonNullable<typeof eats> = [];
  const seen = new Set<string>();
  for (const e of eats ?? []) {
    const key = e.quick || e.unscanned ? `${e.barcode}|${e.productName}|${Object.keys(e.exposures).sort().join(',')}` : e.barcode;
    if (seen.has(key)) continue;
    seen.add(key); recent.push(e);
    if (recent.length >= 12) break;
  }

  // a meal you didn't scan; at Light it comes first, above scanning
  const quickCard = (
    <div className="card">
      <div className="card-head">
        <span className="card-icon meal"><Icon name="meal" size={20} /></span>
        <h3>A meal you didn't scan</h3>
      </div>
      <div className="seg small">
        <button className={place === 'home' ? 'sel' : ''} onClick={() => setPlace('home')}>Cooked at home</button>
        <button className={place === 'out' ? 'sel' : ''} onClick={() => setPlace('out')}>Restaurant or takeout</button>
      </div>
      <label className="field">What was it? (optional)
        <input value={mealNote} onChange={e => setMealNote(e.target.value)}
          placeholder={place === 'out' ? 'e.g. takeout pad thai' : 'e.g. chicken stir-fry'} />
      </label>
      <div className="field-label">What was in it? Tap any you know</div>
      <div className="chips">
        {chipGroups.map(g => (
          <button key={g} className={`chip${picked.includes(g) ? ' sel meal' : ''}`} onClick={() => toggle(g)}>
            {picked.includes(g) && <Icon name="check" size={14} />}{groupName(g)}
          </button>
        ))}
        {!moreChips && <button className="text" onClick={() => setMoreChips(true)}>More foods</button>}
      </div>
      {picked.length > 0 && <>
        <div className="field-label">How much did you have?</div>
        <div className="portion-pick">
          {(['small', 'normal', 'large'] as const).map((z, i) => (
            <button key={z} className={size === z ? 'sel' : ''} onClick={() => { haptic(); setSize(z); }}>
              <span className="pp-plate" style={{ transform: `scale(${0.55 + 0.3 * Math.sqrt([0.5, 1, 2][i])})` }} />
              {z === 'small' ? 'Less than usual' : z === 'normal' ? 'My usual' : 'More than usual'}
            </button>
          ))}
        </div>
      </>}
      {picked.length > 0 && feats.noneOfTheOthers && (
        <label className="check-row" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={listedAll} onChange={e => setListedAll(e.target.checked)} />
          <span>None of the other foods above were in it</span>
        </label>
      )}
      <button ref={btn} className="primary" onClick={logMeal}>Log this meal</button>
      <div className="muted small" style={{ marginTop: 8 }}>
        {picked.length === 0
          ? <>With nothing tapped, its ingredients are unknown: it doesn't count for or against any food, but it
              keeps a symptom after it from being blamed only on the food you scanned.</>
          : listedAll && feats.noneOfTheOthers
            ? <>It counts for the foods you tapped and against the other foods shown above. How much you had
                helps show whether more of a food brings symptoms on more often.</>
            : <>It counts for the foods you tapped. The other foods on the list are left unknown, since a
                {place === 'out' ? ' restaurant' : ''} meal can hide ingredients like butter or garlic.</>}
      </div>
    </div>
  );

  return (
    <div>
      <WhenPicker label="When did you eat?" value={when} onChange={setWhen} />
      <CookedPicker value={cookedDays} onChange={setCookedDays} />

      {recent.length > 0 && <>
        <div className="field-label">Had one of these again? Tap to log it</div>
        <div className="recent-rail">
          {recent.map(e => {
            const done = logged.has(e.id!);
            return (
              <button key={e.id} className={`recent-pill${done ? ' logged' : ''}`}
                onClick={ev => { void relog(e.id!, ev.currentTarget); }}>
                <span className="rp-name">{e.productName}</span>
                <span className="rp-meta">
                  {done ? <><span className="check-pop"><Icon name="check" size={14} /></span>Logged</> : <><Icon name="repeat" size={14} />{eatDetail(e)}</>}
                </span>
              </button>
            );
          })}
        </div>
      </>}

      {!feats.scanFirst && quickCard}

      {nutrition && (
        <FoodSearch time={() => whenToTime(when)} cooked={t => cookedFor(t, cookedDays)} weightUnit={nutritionSettings?.weightUnit ?? 'kg'}
          eats={eats ?? []} onDone={onDone} />
      )}

      <button className="secondary" style={{ marginBottom: 16 }} onClick={onScan}>
        <Icon name="scan" size={20} />Scan a package instead
      </button>

      {nutrition && <QuickAdd time={() => whenToTime(when)} onDone={onDone} />}

      {feats.scanFirst && quickCard}
    </div>
  );
}
