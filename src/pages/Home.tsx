import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import type { EatEvent, ModelState, OtherCause } from '../types';
import { isAlcoholicDrink } from '../lib/drinks';
import { CLASS_LABEL, OTHER_CAUSES } from '../types';
import { useCheckins, useDailyTarget, useEats, useLogLevel, useNutrition, useNutritionDays, useReactions, useSleepTimes } from '../hooks';
import { LEVEL_INFO, levelFeatures } from '../lib/logLevel';
import LogLevelSetup from '../components/LogLevelSetup';
import { FoodDiary, NutritionSettingsCard, NutritionTile } from './NutritionCards';
import { MicroSection, MicroSummary } from './MicroCards';
import { BodySection, BodySummary } from './BodyCards';
import { fmtKcal, fmtMacro, type NutritionSettings } from '../lib/nutrition';
import type { KnownAllergy } from '../lib/allergies';
import { checkinStreak, localDay, weekGrid } from '../lib/vizData';
import { celebrate } from '../lib/feel';
import { checkInDay } from '../lib/checkin';
import { fmtTimes, rankLinks, rateRatio } from '../lib/stats';
import Icon, { type IconName } from '../components/Icon';
import { DayClock, FoodBubbles, WeekStrip } from '../components/viz';
import Topic from '../components/Topic';
import ResultsSection, { AllergiesSection, CLASS_ICON, DoctorReportCard } from './InsightsPage';
import LogsList from './LogsList';
import { ChancesCard, GuidedTestsCard, TimingCard } from './AccuracyCards';
import { AboutCard, BackupCard, HealthConnectCard, LookCard, ReminderCard, SleepCard } from './AppCards';
import { isNative, platform } from '../lib/platform';
import { HEALTH_CONNECT_BUILT, HEALTH_CONNECT_KEY, parseHealthConnect, type HealthConnectSettings } from '../lib/healthConnect';
import { DEFAULT_REMINDER, parseReminder } from '../lib/reminderSchedule';
import { GLASS_KEY, parseGlassMode, type GlassMode } from '../lib/glass';
import { AUTO_BACKUP_KEY, lastBackupAt, parseAutoBackup } from '../lib/autoBackupPlan';

const DAY = 86400_000;

/**
 * The pages, left to right. Home sits second so there is a page on each
 * side of it. New sections go on the page they belong to, with a tile on
 * Home that shows their state and jumps to them.
 */
export const PAGES = ['Your days', 'Home', 'Results', 'Your data'] as const;
export const HOME_PAGE = 1;
export const PAGE_OF: Record<string, number> = {
  today: 0, diary: 0, weeks: 0, logs: 0,
  results: 2, chances: 2, tests: 2, timing: 2, allergies: 2, foods: 2, report: 2,
  backup: 3, logging: 3, nutrition: 3, reminder: 3, sleep: 3, look: 3, about: 3,
};

/** Current time, refreshed every minute so the clock and check-in move on. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    const vis = () => { if (!document.hidden) setNow(Date.now()); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', vis); };
  }, []);
  return now;
}

/** Everything the pages summarize, read once. */
function useData(model?: ModelState, allergies?: KnownAllergy[]) {
  const eats = useEats();
  const reactions = useReactions();
  const checkins = useCheckins();
  const meta = useLiveQuery(async () => {
    const [exp, rem, glass, auto] = await Promise.all([
      db.meta.get('lastExportAt'), db.meta.get('checkinReminder'), db.meta.get(GLASS_KEY), db.meta.get(AUTO_BACKUP_KEY)]);
    const autoState = parseAutoBackup(auto?.value, isNative);
    return {
      // the newest of an export and an automatic backup
      lastExport: lastBackupAt(exp?.value as number | undefined, autoState),
      autoBackup: isNative && autoState.enabled,
      reminder: rem === undefined ? DEFAULT_REMINDER : parseReminder(rem.value),
      glass: parseGlassMode(glass?.value),
    };
  }, []);
  const now = useNow();
  if (!eats || !reactions || !checkins || !meta) return null;
  const startToday = new Date(now).setHours(0, 0, 0, 0);
  const days = checkins.map(c => c.day);
  const cells = weekGrid(eats.map(e => e.timestamp), reactions.map(r => r.timestamp), days, now);
  const linked = new Set((model?.suspects ?? []).flatMap(s => s.groups));
  return {
    eats, reactions, days, now, meta, cells, linked,
    empty: eats.length === 0 && reactions.length === 0,
    mealsToday: eats.filter(e => e.timestamp >= startToday && e.timestamp <= now).length,
    symptomsToday: reactions.filter(r => r.timestamp >= startToday && r.timestamp <= now).length,
    streak: checkinStreak(days, now),
    checked28: cells.filter(c => c.checked).length,
    foods: model?.groups.filter(g => g.nExposed > 0) ?? [],
    diagnosed: allergies?.filter(a => a.kind === 'diagnosed').length ?? 0,
    suspected: allergies?.filter(a => a.kind === 'suspected').length ?? 0,
  };
}
type Data = NonNullable<ReturnType<typeof useData>>;

const summaries = (d: Data, model?: ModelState, allergies?: KnownAllergy[]) => ({
  today: d.mealsToday + d.symptomsToday === 0 ? 'Nothing logged yet today'
    : `${count(d.mealsToday, 'meal')} and ${count(d.symptomsToday, 'symptom')} so far`,
  results: resultsSummary(model),
  chances: chancesSummary(model),
  tests: 'Short tests that would settle what is unclear',
  timing: model?.timing?.length ? `Learned for ${model.timing.map(t => CLASS_LABEL[t.symptomClass]).join(', ')}` : 'Learned once symptoms follow a linked food',
  allergies: !allergies || allergies.length === 0 ? 'None listed'
    : [d.diagnosed && `${d.diagnosed} diagnosed`, d.suspected && `${d.suspected} suspected`].filter(Boolean).join(' and '),
  weeks: d.streak > 0 ? `${d.streak}-day check-in streak` : `${count(d.checked28, 'day')} checked in`,
  foods: d.foods.length === 0 ? 'Nothing scanned yet'
    : `${count(d.foods.length, 'food group')}${d.linked.size ? `, ${d.linked.size} linked` : ''}`,
  logs: d.empty ? 'Nothing yet' : `${count(d.eats.length, 'meal')} and ${count(d.reactions.length, 'symptom')}`,
  report: d.empty || !model ? 'Available after your first logs' : 'Ready to make',
  backup: d.meta.lastExport ? `Last backed up ${shortDate(d.meta.lastExport, d.now)}` : 'Not backed up yet',
  reminder: d.meta.reminder.enabled ? `Every day at ${clock(d.meta.reminder.hour, d.meta.reminder.minute)}` : 'Off',
  look: LOOK_LABEL[d.meta.glass],
  about: 'Privacy, limits, and deleting your data',
});

/**
 * The home page: a one-screen summary. Each tile names a part of the app,
 * shows where it stands and jumps to it, so nothing has to be looked for.
 */
export function HomePage({ model, allergies, banner, onJump, onLogSymptom, onLogMeal, onScan }: {
  model?: ModelState; allergies?: KnownAllergy[]; banner?: ReactNode;
  onJump: (topic: string) => void; onLogSymptom: () => void; onLogMeal: () => void; onScan: () => void;
}) {
  const d = useData(model, allergies);
  const nutrition = useNutrition();
  const level = useLogLevel();
  if (!d) return null;
  // the strongest link, in the same order as Results
  const ranked = rankLinks(model?.suspects ?? []).map(s => ({ s, r: rateRatio(s.nExposedFollowed, s.nExposed, s.nOtherFollowed, s.nOther) }));
  const top = ranked[0]?.s;
  const topRatio = ranked[0]?.r;
  const r = model?.readiness;
  const learnPct = r ? Math.round(100 * (Math.min(1, r.days / r.daysNeeded) + Math.min(1, r.analysedMeals / r.mealsNeeded)
    + Math.min(1, r.reactions / r.reactionsNeeded)) / 3) : 0;
  const backupStale = !d.meta.lastExport || d.now - d.meta.lastExport > 14 * DAY;
  const backupLate = backupStale && d.eats.length + d.reactions.length >= 10;

  return (
    <div className="feed">
      {d.empty && <Welcome onScan={onScan} onLogMeal={onLogMeal} onLogSymptom={onLogSymptom} />}
      <CheckIn now={d.now} checkins={d.days} reactions={d.reactions.map(r => r.timestamp)} onLogSymptom={onLogSymptom}
        drinkDays={drinkDays(d.eats)}
        askFood={!!nutrition?.enabled} askCauses={levelFeatures(level ?? undefined).causeChips} />
      {banner}

      <button className="hero card appear" onClick={() => onJump('results')}>
        {model?.ready && top && topRatio ? <>
          <span className="card-icon symptom"><Icon name={CLASS_ICON[top.symptomClass]} size={22} /></span>
          <span className="hero-text">
            <span className="hero-k">Strongest link{model.suspects.length > 1 ? ` of ${model.suspects.length}` : ''}</span>
            <b>{top.labels.join(' + ')}</b>
            <span className="hero-sub">{cap(CLASS_LABEL[top.symptomClass])}{Number.isFinite(topRatio.est) ? `, ${fmtTimes(topRatio.est)}× as often` : ''}</span>
          </span>
        </> : <>
          <span className="card-icon"><Icon name="sparkle" size={22} /></span>
          <span className="hero-text">
            <span className="hero-k">What your logs show</span>
            <b>{!model ? 'Working it out…' : model.ready ? 'No links found yet' : `Learning, ${learnPct}% of the way`}</b>
            {model && !model.ready && <span className="hero-bar"><i style={{ width: `${learnPct}%` }} /></span>}
          </span>
        </>}
        <Icon name="chevron" size={20} />
      </button>

      <div className="tiles">
        {nutrition?.enabled && <NutritionTile settings={nutrition} now={d.now} onClick={() => onJump('diary')} />}
        <Tile icon="clock" label="Today" value={`${d.mealsToday} · ${d.symptomsToday}`} sub="meals · symptoms" onClick={() => onJump('today')} />
        <Tile icon="flame" label="Streak" value={String(d.streak)} sub={d.streak === 1 ? 'day checked in' : 'days checked in'} onClick={() => onJump('weeks')} />
        <Tile icon="shield" tone={d.diagnosed ? 'red' : undefined} label="Allergies" value={String(d.diagnosed + d.suspected)}
          sub={d.diagnosed + d.suspected === 0 ? 'none listed' : `${d.diagnosed} diagnosed · ${d.suspected} suspected`} onClick={() => onJump('allergies')} />
        <Tile icon="meal" tone="meal" label="Foods" value={String(d.foods.length)}
          sub={d.linked.size ? `groups · ${d.linked.size} linked` : 'food groups'} onClick={() => onJump('foods')} />
        <Tile icon="history" label="Logs" value={String(d.eats.length + d.reactions.length)}
          sub={`${d.eats.length} meals · ${d.reactions.length} symptoms`} onClick={() => onJump('logs')} />
        <Tile icon="file" label="Doctor report" value={d.empty ? 'Later' : 'Ready'} sub="PDF to share" onClick={() => onJump('report')} />
        <Tile icon={backupLate ? 'alert' : 'save'} tone={backupLate ? 'amber' : undefined} label="Backup"
          value={d.meta.lastExport ? cap(shortDate(d.meta.lastExport, d.now)) : 'Never'}
          sub={d.meta.autoBackup ? 'automatic, last saved' : 'last backup'} onClick={() => onJump('backup')} />
        {isNative
          ? <Tile icon="bell" label="Reminder" value={d.meta.reminder.enabled ? clock(d.meta.reminder.hour, d.meta.reminder.minute) : 'Off'}
              sub="daily check-in" onClick={() => onJump('reminder')} />
          : <Tile icon="eye" label="Look" value={LOOK_SHORT[d.meta.glass]} sub="glass or solid" onClick={() => onJump('look')} />}
      </div>
      <div className="tiles-foot">
        {isNative && <button onClick={() => onJump('look')}><Icon name="eye" size={16} />Look: {LOOK_SHORT[d.meta.glass]}</button>}
        <button onClick={() => onJump('about')}><Icon name="info" size={16} />About and deleting data</button>
      </div>
    </div>
  );
}

function Tile({ icon, tone, label, value, sub, onClick }: {
  icon: IconName; tone?: 'meal' | 'red' | 'amber'; label: string; value: string; sub: string; onClick: () => void;
}) {
  return (
    <button className="tile card" onClick={onClick}>
      <span className="tile-top"><span className={`tile-icon${tone ? ` ${tone}` : ''}`}><Icon name={icon} size={16} /></span>{label}</span>
      <b>{value}</b>
      <span className="tile-sub">{sub}</span>
    </button>
  );
}

/** Left of home: today's clock, the four-week strip, and every log. */
export function DaysPage({ model, allergies }: { model?: ModelState; allergies?: KnownAllergy[] }) {
  const d = useData(model, allergies);
  const nutrition = useNutrition();
  if (!d) return null;
  const s = summaries(d, model, allergies);
  return (
    <div className="feed">
      <Topic id="today" icon="clock" title="Today" defaultOpen summary={s.today}>
        <div className="card">
          {d.mealsToday + d.symptomsToday > 0
            ? <DayClock eats={d.eats} reactions={d.reactions} now={d.now} />
            : <div className="muted small">Meals and symptoms you log today show here on a 24-hour clock.</div>}
        </div>
      </Topic>
      {nutrition?.enabled && (
        <Topic id="diary" icon="pie" tone="meal" title="Food diary" defaultOpen summary={<DiarySummary settings={nutrition} now={d.now} />}>
          <FoodDiary settings={nutrition} now={d.now} />
        </Topic>
      )}
      {nutrition?.enabled && !nutrition.hideWeight && (
        <Topic id="body" icon="scale" title="Body" summary={<BodySummary settings={nutrition} now={d.now} />}>
          <BodySection settings={nutrition} now={d.now} />
        </Topic>
      )}
      {nutrition?.enabled && (
        <Topic id="micros" icon="bolt" tone="meal" title="Vitamins and minerals" summary={<MicroSummary settings={nutrition} now={d.now} model={model} allergies={allergies} />}>
          <MicroSection settings={nutrition} now={d.now} model={model} allergies={allergies} />
        </Topic>
      )}
      <Topic id="weeks" icon="flame" title="Your last four weeks" defaultOpen summary={s.weeks}>
        <div className="card">
          <WeekStrip cells={d.cells} />
          <div className="muted small" style={{ marginTop: 8 }}>
            {d.streak >= 2 ? `${d.streak} check-ins in a row. Each one makes your results more reliable.`
              : 'Check in each evening to build a streak. Only checked-in days count as days without symptoms.'}
          </div>
        </div>
      </Topic>
      <Topic id="logs" icon="history" title="Everything you've logged" defaultOpen summary={s.logs}>
        <LogsList />
      </Topic>
    </div>
  );
}

/** Right of home: what the logs show, the allergy list, foods, and the report. */
export function ResultsPage({ model, allergies, onEditAllergies }: {
  model?: ModelState; allergies?: KnownAllergy[]; onEditAllergies: () => void;
}) {
  const d = useData(model, allergies);
  if (!d) return null;
  const s = summaries(d, model, allergies);
  return (
    <div className="feed">
      <Topic id="results" icon="sparkle" title="What your logs show" defaultOpen summary={s.results}>
        {model ? <ResultsSection model={model} />
          : <div className="card muted small">Working it out…</div>}
      </Topic>
      {model?.ready && <>
        <Topic id="chances" icon="insights" title="How likely each food is" defaultOpen summary={s.chances}>
          <ChancesCard model={model} />
        </Topic>
        <Topic id="tests" icon="sparkle" title="Tests that would settle it" summary={s.tests}>
          <GuidedTestsCard model={model} allergies={allergies} />
        </Topic>
        <Topic id="timing" icon="clock" title="When your symptoms start" summary={s.timing}>
          <TimingCard model={model} />
        </Topic>
      </>}
      <Topic id="allergies" icon="shield" tone={d.diagnosed > 0 ? 'red' : undefined} title="Your allergies" defaultOpen summary={s.allergies}>
        <AllergiesSection model={model} allergies={allergies} onEdit={onEditAllergies} />
      </Topic>
      <Topic id="foods" icon="meal" tone="meal" title="What you eat" summary={s.foods}>
        <div className="card">
          {d.foods.length > 0 ? <FoodBubbles groups={model!.groups} linked={d.linked} />
            : <div className="muted small">Scan the foods you eat and each ingredient group shows here, sized by how often you have it.</div>}
        </div>
      </Topic>
      <Topic id="report" icon="file" title="Report for your doctor" summary={s.report}>
        {model ? <DoctorReportCard model={model} allergies={allergies ?? []} />
          : <div className="card muted small">Working it out…</div>}
      </Topic>
    </div>
  );
}

/** Far right: backup, reminder, look, and about. */
export function DataPage({ model, allergies }: { model?: ModelState; allergies?: KnownAllergy[] }) {
  const d = useData(model, allergies);
  const nutrition = useNutrition();
  const hc = parseHealthConnect(useLiveQuery(() => db.meta.get(HEALTH_CONNECT_KEY), [])?.value);
  if (!d) return null;
  const s = summaries(d, model, allergies);
  return (
    <div className="feed">
      <Topic id="backup" icon="save" title="Backup" defaultOpen summary={s.backup}><BackupCard /></Topic>
      <Topic id="logging" icon="history" title="How much you log" summary={<LevelSummary />}><LevelCard /></Topic>
      <Topic id="nutrition" icon="pie" title="Calories and macros" summary={<NutritionSummary />}><NutritionSettingsCard /></Topic>
      {isNative && <Topic id="reminder" icon="bell" title="Check-in reminder" defaultOpen summary={s.reminder}><ReminderCard /></Topic>}
      {platform === 'android' && HEALTH_CONNECT_BUILT && (hc.enabled || (nutrition?.enabled && !nutrition.hideWeight)) && <Topic id="health-connect" icon="scale" title="Weight from Health Connect" summary={<HealthConnectSummary s={hc} />}><HealthConnectCard /></Topic>}
      <Topic id="sleep" icon="clock" title="Sleep times" summary={<SleepSummary />}><SleepCard /></Topic>
      <Topic id="look" icon="eye" title="Look" defaultOpen summary={s.look}><LookCard /></Topic>
      <Topic id="about" icon="info" title="About and your data" summary={s.about}><AboutCard /></Topic>
    </div>
  );
}

/** The food diary's header line: today's calories. */
function DiarySummary({ settings, now }: { settings: NutritionSettings; now: number }) {
  const data = useNutritionDays();
  const target = useDailyTarget(settings, now);
  if (!data || target === undefined) return <>…</>;
  const t = data.days.find(x => x.day === localDay(now));
  if (settings.hideCalories) return <>{`${fmtMacro(t?.protein ?? 0)} g protein today`}</>;
  const kcal = t?.kcal ?? 0;
  return <>{target ? `${fmtKcal(kcal)} of ${fmtKcal(target.kcal)} kcal today` : `${fmtKcal(kcal)} kcal today`}</>;
}

function HealthConnectSummary({ s }: { s: HealthConnectSettings }) {
  return <>{!s.enabled ? 'Off' : s.problem ? 'On, needs a look' : 'On, bringing in weigh-ins'}</>;
}

function NutritionSummary() {
  const s = useNutrition();
  if (!s) return <>…</>;
  return <>{s.enabled ? `On, weight in ${s.weightUnit}${s.goal && !s.hideWeight ? ', target from your goal' : s.calorieGoal ? `, goal ${fmtKcal(s.calorieGoal)} kcal` : ''}${s.hideCalories ? ', calories hidden' : ''}` : 'Off'}</>;
}

const LOOK_LABEL: Record<GlassMode, string> = { auto: 'Glass, automatic', on: 'Glass, always on', off: 'Solid panels' };
const LOOK_SHORT: Record<GlassMode, string> = { auto: 'Auto', on: 'Glass', off: 'Solid' };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function LevelSummary() {
  const level = useLogLevel();
  return level ? <>{LEVEL_INFO[level].name}</> : null;
}

function LevelCard() {
  const level = useLogLevel();
  if (level === undefined) return null;
  return <LogLevelSetup current={level ?? undefined} />;
}

function SleepSummary() {
  const sleep = useSleepTimes();
  if (sleep === undefined) return null;
  const t = (m: number) => clock(Math.floor(m / 60), m % 60);
  return <>{sleep ? `In bed by ${t(sleep.bed)}, up at ${t(sleep.wake)}` : 'Off'}</>;
}

function resultsSummary(model?: ModelState): string {
  if (!model) return 'Working it out…';
  if (!model.ready) {
    const r = model.readiness;
    const pct = Math.round(100 * (Math.min(1, r.days / r.daysNeeded) + Math.min(1, r.analysedMeals / r.mealsNeeded)
      + Math.min(1, r.reactions / r.reactionsNeeded)) / 3);
    return `Still learning, ${pct}% of the way`;
  }
  const others = (model.patterns?.length ?? 0) + (model.causes?.length ?? 0);
  if (model.suspects.length === 0) return others ? `${count(others, 'other link')} found` : 'No links found yet';
  return `${count(model.suspects.length, 'food link')}${others ? ` and ${count(others, 'other link')}` : ''} found`;
}

function chancesSummary(model?: ModelState): string {
  const top = (model?.likelihoods ?? []).flatMap(l => l.foods.slice(0, 1)).sort((a, b) => b.p - a.p)[0];
  return top ? `Highest: ${top.label}, ${Math.round(top.p * 100)}%` : 'Shows once a symptom has been logged a few times';
}

function shortDate(t: number, now: number): string {
  const d = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / DAY);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  return `${d} days ago`;
}

function clock(h: number, m: number): string {
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function Welcome({ onScan, onLogMeal, onLogSymptom }: { onScan: () => void; onLogMeal: () => void; onLogSymptom: () => void }) {
  return (
    <div className="card accent appear">
      <h2 style={{ marginTop: 0 }}>Find what your body reacts to</h2>
      <div className="welcome-steps">
        <button onClick={onScan}><span className="ws-n">1</span><span><b>Scan what you eat.</b> Point the camera at a barcode.</span><Icon name="chevron" size={18} /></button>
        <button onClick={onLogSymptom}><span className="ws-n">2</span><span><b>Tap the pink button</b> when you feel something.</span><Icon name="chevron" size={18} /></button>
        <button onClick={onLogMeal}><span className="ws-n">3</span><span><b>Log other meals</b> with the blue button, and check in each evening.</span><Icon name="chevron" size={18} /></button>
      </div>
    </div>
  );
}

// Other things that bring on symptoms. A day marked ill is left out; on the
// others, meals are compared with meals on days like it.
const CAUSE_LABEL: Record<OtherCause, string> = {
  poor_sleep: 'Slept badly', alcohol: 'Had alcohol', pain_reliever: 'Took a pain reliever',
  hard_exercise: 'Hard workout', stress: 'Stressful day', period: 'On my period',
  new_medicine: 'New medicine or supplement', illness: 'Felt ill (cold, bug)',
};

/** Days with a logged drink that has alcohol in it (lib/drinks.ts). */
function drinkDays(eats: readonly EatEvent[]): Set<string> {
  return new Set(eats.filter(isAlcoholicDrink).map(e => localDay(e.timestamp)));
}

/** End-of-day check-in. A day only counts as a day without symptoms once
 * you've said you logged everything that day; days you didn't check in
 * are left out of the analysis instead of being read as symptom-free. */
function CheckIn({ now, checkins, reactions, onLogSymptom, askFood, askCauses = true, drinkDays }: {
  now: number; checkins: string[]; reactions: number[]; onLogSymptom: () => void; askFood?: boolean; askCauses?: boolean;
  drinkDays: Set<string>;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [doneDay, setDoneDay] = useState<string | null>(null);
  const [picked, setCauses] = useState<OtherCause[]>([]);
  const [allFood, setAllFood] = useState(false);
  const today = localDay(now);
  const yesterday = localDay(now - DAY);
  const have = new Set(checkins);
  const due = !have.has(yesterday) && checkins.length + reactions.length > 0 ? yesterday
    : new Date(now).getHours() >= 17 && !have.has(today) ? today : null;
  // keep the card up for a moment after confirming, to show the tick
  const day = due ?? doneDay;
  if (!day) return null;
  const label = day === today ? 'today' : 'yesterday';
  const nOnDay = reactions.filter(t => localDay(t) === day).length;
  const done = doneDay === day;
  // a logged drink with alcohol already makes the day a day with alcohol
  const drank = drinkDays.has(day);
  const causes: OtherCause[] = drank && !picked.includes('alcohol') ? [...picked, 'alcohol'] : picked;
  const confirm = async () => {
    const undo = await checkInDay(day, causes, askFood && allFood ? true : undefined);
    setCauses([]);
    setAllFood(false);
    setDoneDay(day);
    const streak = checkinStreak([...checkins, day], now);
    celebrate(btn.current, streak >= 2 ? `Checked in. ${streak} days in a row!` : 'Checked in. Nice work.', undo);
    setTimeout(() => setDoneDay(null), 1400);
  };
  return (
    <div className={`card accent appear${done ? ' fade-out' : ''}`}>
      <div className="card-head">
        <span className="card-icon"><Icon name="check" size={20} /></span>
        <h3>Did you log all of {label}'s symptoms?</h3>
      </div>
      <div className="small" style={{ marginBottom: 12 }}>
        {nOnDay === 0 ? `You haven't logged any for ${label}.` : `You've logged ${nOnDay} for ${label}.`}{' '}
        Only days you confirm count, so a day you skip isn't mistaken for a day without symptoms.
      </div>
      {!done && <>
        <div className="field-label">{askCauses ? `Anything else ${label === 'today' ? 'today' : 'that day'}?` : 'Were you ill?'}</div>
        <div className="chips cause-chips">
          {/* Light asks only about illness, whose days are left out so a stomach bug isn't blamed on food */}
          {(askCauses ? OTHER_CAUSES : ['illness'] as OtherCause[]).map(c => (
            <button key={c} className={`chip${causes.includes(c) ? ' sel' : ''}`} aria-pressed={causes.includes(c)}
              disabled={drank && c === 'alcohol'}
              onClick={() => setCauses(x => x.includes(c) ? x.filter(y => y !== c) : [...x, c])}>
              {causes.includes(c) && <Icon name="check" size={14} />}{CAUSE_LABEL[c]}
            </button>
          ))}
        </div>
        {drank && askCauses && <div className="muted small" style={{ marginTop: -6, marginBottom: 12 }}>Had alcohol is ticked for the drink you logged.</div>}
        {askFood && (
          <label className="check-row" style={{ marginBottom: 12, minHeight: 44 }}>
            <input type="checkbox" checked={allFood} onChange={e => setAllFood(e.target.checked)} />
            <span>I logged everything I ate {label}</span>
          </label>
        )}
      </>}
      <div className="row">
        <button ref={btn} className={`primary${done ? ' done' : ''}`} onClick={confirm} disabled={done}>
          {done ? <><span className="check-pop"><Icon name="check" /></span>Checked in</>
            : nOnDay === 0 ? `No symptoms ${label}` : 'Yes, all logged'}
        </button>
        {!done && <button className="secondary" onClick={onLogSymptom}>Log one first</button>}
      </div>
    </div>
  );
}
