// Vitamins and minerals: average daily intake over the last fully logged
// days against reference intakes, how much of it is measured, and foods that
// would fill the gaps.
import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { ModelState, Recipe } from '../types';
import type { KnownAllergy } from '../lib/allergies';
import { allergyShort, groupName } from '../lib/allergies';
import { saveNutrition, useDailyTarget, useNutritionDays } from '../hooks';
import type { NutritionSettings } from '../lib/nutrition';
import { amountText, loadFoods, type FoodIndex } from '../lib/foods';
import { loadMicros, type MicroTable } from '../lib/micros/file';
import { ageFrom, type DriProfile } from '../lib/micros/dri';
import { MICROS, SECTIONS, fmtMicro, type MicroKey } from '../lib/micros/nutrients';
import { makeMatcher, mealMicros } from '../lib/micros/meals';
import { coverage, K_PER_NA_GOAL, MIN_DAYS, WINDOW_DAYS, type Coverage, type NutrientCoverage, type Status } from '../lib/micros/coverage';
import { blockedGroups, linkedNutrients, suggestFoods, textBlocks, type GapIdeas } from '../lib/micros/suggest';
import type { Sex } from '../lib/energy';
import './micro.css';

/** Age and sex for reference intakes: set here, else from the body profile. */
export function driProfile(s: NutritionSettings, now: number): DriProfile {
  const sex = s.dri?.sex ?? s.body?.sex;
  const birthYear = s.dri?.birthYear ?? s.body?.birthYear;
  return { ...(sex ? { sex } : {}), ...(birthYear ? { age: ageFrom(birthYear, now) } : {}) };
}

interface MicroData { cov: Coverage; ideas: GapIdeas[]; blockedNames: string[]; fiberLinked: boolean }

/** Loads the food list and the vitamin and mineral file, and works out coverage from live data. */
function useMicroData(settings: NutritionSettings, now: number, model: ModelState | undefined, allergies: KnownAllergy[] | undefined):
  { data: MicroData | null; error: string | null } {
  const days = useNutritionDays();
  const target = useDailyTarget(settings, now);
  const recipes = useLiveQuery(() => db.recipes.toArray(), []);
  const [lists, setLists] = useState<{ ix: FoodIndex; table: MicroTable } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    // after the app has settled: the two lists take a moment to read on a slow phone
    const t = setTimeout(() => {
      Promise.all([loadFoods(), loadMicros()])
        .then(([ix, table]) => { if (live) setLists({ ix, table }); })
        .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    }, 1200);
    return () => { live = false; clearTimeout(t); };
  }, []);
  const p0 = driProfile(settings, now);
  const profile = useMemo<DriProfile>(() => ({ ...(p0.sex ? { sex: p0.sex } : {}), ...(p0.age !== undefined ? { age: p0.age } : {}) }), [p0.sex, p0.age]);
  const data = useMemo(() => {
    if (!days || !lists || !recipes || target === undefined || !allergies) return null;
    const rMap = new Map<string, Recipe>(recipes.filter((r: Recipe) => r.id !== undefined).map((r: Recipe) => [String(r.id), r]));
    const match = makeMatcher(lists.ix, lists.table);
    const ctx = { products: days.products, recipes: rMap, table: lists.table, match };
    const fullDays = new Set(days.days.filter(d => d.allLogged).map(d => d.day));
    // most of a day's eating: 60% of the calorie target, or 1,200 kcal without one
    const minKcal = target?.kcal ? 0.6 * target.kcal : 1200;
    const cov = coverage(days.eats, e => mealMicros(e, ctx), profile, { now, fullDays, minKcal });
    const blocked = blockedGroups(allergies, model);
    const skip = linkedNutrients(model);
    const eaten = new Set(days.eats.filter(e => e.food?.source === 'usda').map(e => e.productName));
    const ideas = cov.days.length >= MIN_DAYS
      ? suggestFoods(cov, lists.ix.foods, lists.table, { blocked, blockText: textBlocks(allergies), eaten, skip })
      : [];
    const blockedNames = [...new Set([
      ...allergies.map(allergyShort),
      ...[...blocked].filter(g => !allergies.some(a => a.group === g)).map(g => groupName(g).toLowerCase()),
    ])].filter(Boolean);
    return { cov, ideas, blockedNames, fiberLinked: skip.has('fiber') };
  }, [days, lists, recipes, target, allergies, model, now, profile]);
  return { data, error };
}

const STATUS_WORD: Record<Status, string> = {
  low: 'Low', close: 'Nearly there', met: 'Covered', high: 'Above the limit', unclear: 'Not enough data', info: '',
};
const STATUS_TONE: Record<Status, string> = { low: 'amber', close: 'accent', met: 'green', high: 'red', unclear: 'gray', info: 'gray' };

/** The topic's header line. */
export function MicroSummary({ settings, now, model, allergies }: { settings: NutritionSettings; now: number; model?: ModelState; allergies?: KnownAllergy[] }) {
  const { data, error } = useMicroData(settings, now, model, allergies);
  if (error) return <>Not available in this version</>;
  if (!data) return <>Working it out…</>;
  const { cov } = data;
  if (cov.days.length < MIN_DAYS) return <>Shows after {MIN_DAYS} days of logged meals</>;
  const ns = shown(cov);
  const low = ns.filter(n => n.status === 'low').length, high = ns.filter(n => n.status === 'high').length;
  const met = ns.filter(n => n.status === 'met').length;
  const parts = [`${met} of ${ns.filter(n => n.status !== 'info').length} covered`];
  if (low) parts.push(`${low} low`);
  if (high) parts.push(`${high} above the limit`);
  return <>{parts.join(' · ')}</>;
}

const shown = (c: Coverage): NutrientCoverage[] =>
  SECTIONS.flatMap(s => s.keys).map(k => c.nutrients[k]).filter((n): n is NutrientCoverage => !!n);

const shortDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The coverage view itself. */
export function MicroSection({ settings, now, model, allergies }: { settings: NutritionSettings; now: number; model?: ModelState; allergies?: KnownAllergy[] }) {
  const { data, error } = useMicroData(settings, now, model, allergies);
  const profile = driProfile(settings, now);
  if (error) return <div className="card muted small">The vitamin and mineral list isn't in this version of the app yet.</div>;
  if (!data) return <div className="card muted small">Working it out…</div>;
  const { cov, ideas } = data;
  return (
    <div>
      <div className="card">
        {cov.days.length >= MIN_DAYS
          ? <p className="small" style={{ marginTop: 0 }}>
              Your average day over {cov.days.length} {cov.fullDays ? 'days you marked as fully logged' : 'days with most of your meals logged'}
              {' '}({shortDay(cov.days[0])} to {shortDay(cov.days[cov.days.length - 1])}), compared with the reference intake for {who(profile)}.
            </p>
          : <p className="small" style={{ marginTop: 0 }}>
              Log your meals for at least {MIN_DAYS} days (from the food list, by scanning, or as saved meals) and your average
              vitamins and minerals show here. Ticking "I logged everything I ate" at check-in makes it more accurate.
              It looks back over the last {WINDOW_DAYS} days.
            </p>}
        {cov.days.length >= MIN_DAYS && <p className="muted small">
          The small bar on each line shows how much of the number is measured (green, first) and estimated (amber, second); the empty
          part had no data. Tap a nutrient for details.
        </p>}
        <ProfileEditor settings={settings} profile={profile} />
      </div>
      {cov.days.length >= MIN_DAYS && <>
        {SECTIONS.map(s => (
          <div className="card micro-card" key={s.id}>
            <div className="field-label">{s.title}</div>
            {s.id === 'electrolytes' && cov.balance && <BalanceRow cov={cov} />}
            {s.keys.map(k => cov.nutrients[k] ? <NutrientRow key={k} n={cov.nutrients[k]!} /> : null)}
          </div>
        ))}
        <Ideas ideas={ideas} blockedNames={data.blockedNames} fiberLinked={data.fiberLinked && !!cov.nutrients.fiber && (cov.nutrients.fiber.status === 'low' || cov.nutrients.fiber.status === 'close')} />
        {cov.matches.length > 0 && <Matches matches={cov.matches} />}
      </>}
      <div className="card flat muted small">
        Reference intakes are the U.S. National Academies' amounts for healthy people of your age and sex: the recommended amount, or an
        adequate amount where no recommendation exists, and the upper limit where one applies to food. Needs differ in pregnancy and
        breastfeeding, and from person to person, so a doctor or dietitian is the one to ask about your own needs. Food databases
        don't measure every nutrient in every food, so use these numbers as a guide.
      </div>
    </div>
  );
}

const who = (p: DriProfile) =>
  p.sex && p.age !== undefined ? `a ${p.sex === 'male' ? 'man' : 'woman'} of ${p.age}`
    : p.sex ? `${p.sex === 'male' ? 'men' : 'women'} aged 31 to 50` : p.age !== undefined ? `adults of ${p.age} (between the male and female amounts)` : 'adults (between the male and female amounts)';

function ProfileEditor({ settings, profile }: { settings: NutritionSettings; profile: DriProfile }) {
  const [open, setOpen] = useState(false);
  const [sex, setSex] = useState<Sex | undefined>(profile.sex);
  const [year, setYear] = useState(String(settings.dri?.birthYear ?? settings.body?.birthYear ?? ''));
  const unset = !profile.sex || profile.age === undefined;
  const y = Number(year);
  const nowYear = new Date().getFullYear();
  const yearOk = year.trim() === '' || (Number.isInteger(y) && y >= 1900 && y <= nowYear - 14);
  if (!open) {
    return (
      <div className="micro-profile">
        <span className="small muted">{unset ? 'Set your age and sex for the amounts that fit you.' : `Amounts for ${who(profile)}.`}</span>
        <button className="text" onClick={() => setOpen(true)}>{unset ? 'Set' : 'Change'}</button>
      </div>
    );
  }
  return (
    <div className="micro-editor">
      <div className="field-label">Sex (reference intakes differ)</div>
      <div className="seg small" role="group" aria-label="Sex">
        {(['female', 'male'] as Sex[]).map(s => (
          <button key={s} className={sex === s ? 'sel' : ''} aria-pressed={sex === s} onClick={() => setSex(s)}>{s === 'female' ? 'Female' : 'Male'}</button>
        ))}
      </div>
      <label className="field">Year you were born
        <input inputMode="numeric" value={year} onChange={e => setYear(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))} placeholder="e.g. 1990" />
      </label>
      {!yearOk && <p className="small" style={{ color: 'var(--red)' }}>Enter a year between 1900 and {nowYear - 14}.</p>}
      <div className="row-actions">
        <button className="primary" disabled={!yearOk || (!sex && year.trim() === '')} onClick={async () => {
          await saveNutrition({ dri: { ...(sex ? { sex } : {}), ...(year.trim() ? { birthYear: y } : {}) } });
          setOpen(false);
        }}>Save</button>
        <button className="secondary" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <p className="muted small">Kept on this phone only, like the rest of your data.</p>
    </div>
  );
}

/** One nutrient: average, a bar against its reference, and what the number rests on. */
function NutrientRow({ n }: { n: NutrientCoverage }) {
  const [open, setOpen] = useState(false);
  const def = MICROS[n.key];
  const t = n.ref.target, lim = n.ref.limit;
  const scale = Math.max(t ?? 0, lim ?? 0, n.avg) * (lim ? 1.1 : 1.25) || 1;
  const word = n.key === 'sodium' && n.status === 'high' ? `Above ${fmtMicro(lim!, def.unit)}` : STATUS_WORD[n.status];
  const amount = t
    ? `${fmtMicro(n.avg, def.unit)} of ${fmtMicro(t, def.unit)} a day${n.ref.kind === 'guide' ? ' (general guidance)' : ''}`
    : `${fmtMicro(n.avg, def.unit)} a day`;
  return (
    <div className="micro-row">
      <button className="micro-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="micro-name">{def.label}</span>
        {word && <span className={`badge ${STATUS_TONE[n.status]}`}>{word}</span>}
      </button>
      <div className="micro-bar" role="img" aria-label={`${def.label}: ${amount}${word ? `, ${word.toLowerCase()}` : ''}`}>
        <i className={`fill ${STATUS_TONE[n.status]}`} style={{ width: `${Math.min(100, (n.avg / scale) * 100)}%` }} />
        {t ? <b className="tick" style={{ left: `${(t / scale) * 100}%` }} /> : null}
        {lim ? <b className="tick limit" style={{ left: `${(lim / scale) * 100}%` }} /> : null}
      </div>
      <div className="micro-sub small">
        <span>{amount}{n.share !== undefined && n.key !== 'sodium' && n.key !== 'chloride' ? ` (${pct(n.share)})` : ''}</span>
        <CoverageDots n={n} />
      </div>
      {open && (
        <div className="micro-more small">
          <p>{coverageText(n)}</p>
          {lim !== undefined && <p>{n.ref.limitKind === 'cdrr'
            ? `Health authorities suggest keeping sodium under ${fmtMicro(lim, def.unit)} a day.`
            : `Upper limit from food: ${fmtMicro(lim, def.unit)} a day.`}</p>}
          {n.sources.length > 0 && <p>Most of it came from: {n.sources.map(s => `${s.name} (${fmtMicro(s.amt, def.unit)} a day)`).join(', ')}.</p>}
          {NOTES[n.key] && <p className="muted">{NOTES[n.key]}</p>}
        </div>
      )}
    </div>
  );
}

/** Measured, estimated and missing shares of the days' calories, as three small segments. */
function CoverageDots({ n }: { n: NutrientCoverage }) {
  return (
    <span className="micro-cov" role="img" aria-label={`Data: ${pct(n.real)} measured, ${pct(n.est)} estimated, ${pct(n.missing)} missing`}>
      <i className="real" style={{ width: `${n.real * 100}%` }} />
      <i className="est" style={{ width: `${n.est * 100}%` }} />
      <i className="none" style={{ width: `${n.missing * 100}%` }} />
    </span>
  );
}

function coverageText(n: NutrientCoverage): string {
  const parts = [`measured for ${pct(n.real)} of your calories`];
  if (n.est > 0.005) parts.push(`estimated for ${pct(n.est)}`);
  if (n.missing > 0.005) parts.push(`missing for ${pct(n.missing)}`);
  const base = `Data: ${parts.join(', ')}.`;
  if (n.status === 'unclear') return `${base} With that much missing, ReacTrack can't tell a real shortfall from foods without data, so it doesn't call this low.`;
  if (n.missing > 0.1) return `${base} The real amount is probably somewhat higher than shown.`;
  return base;
}

const NOTES: Partial<Record<MicroKey, string>> = {
  choline: 'Choline isn\'t on most food labels. USDA has measured it in many foods; for a food without a value, ReacTrack borrows one from the most similar USDA food (or works it out from a dish\'s ingredients), adjusted for calories, and counts it as estimated. Eggs, meat, fish, soybeans and some vegetables are the richest sources.',
  chloride: 'Almost all chloride comes from salt, so ReacTrack works it out from your sodium. It\'s always an estimate.',
  sodium: 'Sodium is on nearly every label, so this one is usually measured. Little sodium isn\'t flagged; nearly everyone gets enough.',
  potassium: 'Potassium and sodium work as a pair; the balance at the top of this card compares them.',
  magnesium: 'Nuts, seeds, beans, whole grains and leafy greens are the usual sources.',
  vitA: 'Counted as retinol activity equivalents. The upper limit applies only to preformed vitamin A (from animal foods and added vitamin A), so plant foods never trip it.',
  vitD: 'Few foods have much vitamin D, and the body also makes it in sunlight, which this can\'t count.',
  iodine: 'Iodine is rarely measured in food databases, and iodized salt, a major source, can\'t be told apart from plain salt, so this is usually "not enough data".',
  k2: 'Only the MK-4 form is measured, in a few animal foods, and there is no reference intake for it. Fermented foods\' K2 isn\'t in USDA\'s data.',
  epaDha: 'EPA and DHA are the omega-3s in fish and seafood. There\'s no official reference intake; about 250 mg a day, roughly two servings of fish a week, is common guidance.',
  ala: 'ALA is the plant omega-3, in flax, chia, walnuts and canola oil.',
  niacin: 'USDA counts niacin itself; the body also makes some from protein, so the real figure is a little higher.',
  fiber: 'Fiber comes from the labels and USDA values ReacTrack already uses for your macros.',
  folate: 'Counted as dietary folate equivalents where USDA gives them.',
};

/** Potassium per sodium, by weight. */
function BalanceRow({ cov }: { cov: Coverage }) {
  const b = cov.balance!;
  const word = b.status === 'met' ? 'Balanced' : b.status === 'close' ? 'Nearly there' : b.status === 'unclear' ? 'Not enough data' : 'More sodium than potassium';
  const tone = b.status === 'met' ? 'green' : b.status === 'close' ? 'accent' : b.status === 'unclear' ? 'gray' : 'amber';
  const r = Math.round(b.ratio * 10) / 10;
  return (
    <div className="micro-row">
      <div className="micro-head static">
        <span className="micro-name">Potassium to sodium</span>
        <span className={`badge ${tone}`}>{word}</span>
      </div>
      <div className="micro-bar" role="img" aria-label={`${r} mg of potassium for each mg of sodium; guidance is about ${K_PER_NA_GOAL} or more`}>
        <i className={`fill ${tone}`} style={{ width: `${Math.min(100, (b.ratio / (K_PER_NA_GOAL * 1.5)) * 100)}%` }} />
        <b className="tick" style={{ left: `${(1 / 1.5) * 100}%` }} />
      </div>
      <div className="micro-sub small">
        <span>{r} mg of potassium for each mg of sodium. World Health Organization advice works out to about {K_PER_NA_GOAL} or more.</span>
      </div>
    </div>
  );
}

function Ideas({ ideas, blockedNames, fiberLinked }: { ideas: GapIdeas[]; blockedNames: string[]; fiberLinked: boolean }) {
  const withIdeas = ideas.filter(g => g.ideas.length);
  if (!withIdeas.length && !fiberLinked) {
    return <div className="card small"><div className="field-label">Foods that would fill the gaps</div>
      <p className="muted" style={{ margin: 0 }}>{ideas.length ? 'No foods on the list fit around your allergies and linked foods for these.' : 'Nothing well short of its reference right now. Keep logging and this keeps checking.'}</p></div>;
  }
  return (
    <div className="card micro-card">
      <div className="field-label">Foods that would fill the gaps</div>
      <p className="muted small" style={{ marginTop: 0 }}>Everyday foods rich in what your days run short of, by a usual portion. Variety covers more than any one food.</p>
      {withIdeas.map(({ gap, ideas: list }) => (
        <div className="micro-ideas" key={gap.key}>
          <b>{MICROS[gap.key].label}</b>
          <span className="muted small"> · about {fmtMicro(Math.max(0, gap.ref.target! - gap.avg), MICROS[gap.key].unit)} a day short</span>
          <ul>
            {list.map(i => (
              <li key={i.food.id}>
                <span>{i.name}</span>
                <span className="muted"> ({amountText(i.portion.amount, i.portion.unit)}, {Math.round(i.portion.grams)} g)</span>
                {': '}about {pct(Math.min(i.share, 9.99))} of your {MICROS[gap.key].label.toLowerCase()}
                {i.alsoHelps.length > 0 && <span className="muted">, also {i.alsoHelps.map(k => MICROS[k].label.toLowerCase()).join(', ')}</span>}
                {i.eatsAlready && <span className="badge accent micro-eats">You eat this</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {fiberLinked && <p className="muted small">No fiber ideas: your logs link high-fiber meals to symptoms, so adding fiber is worth talking through with a doctor or dietitian first.</p>}
      {blockedNames.length > 0 && <p className="muted small">Left out because of your allergy list or your results: {blockedNames.join(', ')}.</p>}
    </div>
  );
}

function Matches({ matches }: { matches: { product: string; food: string }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card flat small">
      <button className="text" style={{ padding: 0 }} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'} how scanned products were estimated ({matches.length})
      </button>
      {open && <>
        <p className="muted">Labels list only a few vitamins and minerals. For the rest, each product borrows from the closest USDA food by name with similar calories:</p>
        <ul className="micro-matches">
          {matches.map(m => <li key={m.product}>{m.product} <span className="muted">→ {m.food}</span></li>)}
        </ul>
      </>}
    </div>
  );
}
