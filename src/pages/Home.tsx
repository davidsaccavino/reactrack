import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, noteUserWrite } from '../db';
import type { ModelState } from '../types';
import { useCheckins, useEats, useReactions } from '../hooks';
import type { KnownAllergy } from '../lib/allergies';
import { checkinStreak, localDay, weekGrid } from '../lib/vizData';
import { celebrate } from '../lib/feel';
import Icon from '../components/Icon';
import { DayClock, FoodBubbles, WeekStrip } from '../components/viz';
import Topic from '../components/Topic';
import ResultsSection, { AllergiesSection, DoctorReportCard } from './InsightsPage';
import LogsList from './LogsList';
import { AboutCard, BackupCard, LookCard, ReminderCard } from './AppCards';
import { isNative } from '../lib/platform';
import { DEFAULT_REMINDER, parseReminder } from '../lib/reminderSchedule';
import { GLASS_KEY, parseGlassMode, type GlassMode } from '../lib/glass';

const DAY = 86400_000;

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

/**
 * The one screen. Every feature and every piece of data has a labeled topic
 * here with its current state on the header, so nothing needs looking for.
 * The first-run welcome and the day's check-in appear above them when they
 * apply; the bigger topics start open and the smaller ones fold.
 */
export default function Home({ model, allergies, onEditAllergies, onLogSymptom, onLogMeal, onScan }: {
  model?: ModelState; allergies?: KnownAllergy[]; onEditAllergies: () => void;
  onLogSymptom: () => void; onLogMeal: () => void; onScan: () => void;
}) {
  const eats = useEats();
  const reactions = useReactions();
  const checkins = useCheckins();
  const meta = useLiveQuery(async () => {
    const [exp, rem, glass] = await Promise.all([
      db.meta.get('lastExportAt'), db.meta.get('checkinReminder'), db.meta.get(GLASS_KEY)]);
    return {
      lastExport: exp?.value as number | undefined,
      reminder: rem === undefined ? DEFAULT_REMINDER : parseReminder(rem.value),
      glass: parseGlassMode(glass?.value),
    };
  }, []);
  const now = useNow();
  if (!eats || !reactions || !checkins || !meta) return null;

  const empty = eats.length === 0 && reactions.length === 0;
  const startToday = new Date(now).setHours(0, 0, 0, 0);
  const mealsToday = eats.filter(e => e.timestamp >= startToday && e.timestamp <= now).length;
  const symptomsToday = reactions.filter(r => r.timestamp >= startToday && r.timestamp <= now).length;
  const days = checkins.map(c => c.day);
  const streak = checkinStreak(days, now);
  const cells = weekGrid(eats.map(e => e.timestamp), reactions.map(r => r.timestamp), days, now);
  const checked28 = cells.filter(c => c.checked).length;
  const linked = new Set((model?.suspects ?? []).flatMap(s => s.groups));
  const foods = model?.groups.filter(g => g.nExposed > 0) ?? [];
  const diagnosed = allergies?.filter(a => a.kind === 'diagnosed').length ?? 0;
  const suspected = allergies?.filter(a => a.kind === 'suspected').length ?? 0;

  return (
    <div className="feed">
      {empty && <Welcome onScan={onScan} onLogMeal={onLogMeal} onLogSymptom={onLogSymptom} />}
      <CheckIn now={now} checkins={days} reactions={reactions.map(r => r.timestamp)} onLogSymptom={onLogSymptom} />

      <Topic id="today" icon="clock" title="Today" defaultOpen
        summary={mealsToday + symptomsToday === 0 ? 'Nothing logged yet today'
          : `${count(mealsToday, 'meal')} and ${count(symptomsToday, 'symptom')} so far`}>
        <div className="card">
          {mealsToday + symptomsToday > 0
            ? <DayClock eats={eats} reactions={reactions} now={now} />
            : <div className="muted small">Meals and symptoms you log today show here on a 24-hour clock.</div>}
        </div>
      </Topic>

      <Topic id="results" icon="sparkle" title="What your logs show" defaultOpen summary={resultsSummary(model)}>
        {model ? <ResultsSection model={model} allergies={allergies} />
          : <div className="card muted small">Working it out…</div>}
      </Topic>

      <Topic id="allergies" icon="shield" tone={diagnosed > 0 ? 'red' : undefined} title="Your allergies" defaultOpen
        summary={!allergies || allergies.length === 0 ? 'None listed'
          : [diagnosed && `${diagnosed} diagnosed`, suspected && `${suspected} suspected`].filter(Boolean).join(' and ')}>
        <AllergiesSection model={model} allergies={allergies} onEdit={onEditAllergies} />
      </Topic>

      <Topic id="weeks" icon="flame" title="Your last four weeks" defaultOpen
        summary={streak > 0 ? `${streak}-day check-in streak` : `${count(checked28, 'day')} checked in`}>
        <div className="card">
          <WeekStrip cells={cells} />
          <div className="muted small" style={{ marginTop: 8 }}>
            {streak >= 2 ? `${streak} check-ins in a row. Each one makes your results more reliable.`
              : 'Check in each evening to build a streak. Only checked-in days count as days without symptoms.'}
          </div>
        </div>
      </Topic>

      <Topic id="foods" icon="meal" tone="meal" title="What you eat" defaultOpen
        summary={foods.length === 0 ? 'Nothing scanned yet'
          : `${count(foods.length, 'food group')}${linked.size ? `, ${linked.size} linked` : ''}`}>
        <div className="card">
          {foods.length > 0 ? <FoodBubbles groups={model!.groups} linked={linked} />
            : <div className="muted small">Scan the foods you eat and each ingredient group shows here, sized by how often you have it.</div>}
        </div>
      </Topic>

      <Topic id="logs" icon="history" title="Everything you've logged"
        summary={empty ? 'Nothing yet' : `${count(eats.length, 'meal')} and ${count(reactions.length, 'symptom')}`}>
        <LogsList />
      </Topic>

      <Topic id="report" icon="file" title="Report for your doctor"
        summary={empty || !model ? 'Available after your first logs' : 'Ready to make'}>
        {model ? <DoctorReportCard model={model} allergies={allergies ?? []} />
          : <div className="card muted small">Working it out…</div>}
      </Topic>

      <Topic id="backup" icon="save" title="Backup"
        summary={meta.lastExport ? `Last backed up ${shortDate(meta.lastExport, now)}` : 'Not backed up yet'}>
        <BackupCard />
      </Topic>

      {isNative && (
        <Topic id="reminder" icon="bell" title="Check-in reminder"
          summary={meta.reminder.enabled ? `Every day at ${clock(meta.reminder.hour, meta.reminder.minute)}` : 'Off'}>
          <ReminderCard />
        </Topic>
      )}

      <Topic id="look" icon="eye" title="Look" summary={LOOK_LABEL[meta.glass]}>
        <LookCard />
      </Topic>

      <Topic id="about" icon="info" title="About and your data" summary="Privacy, limits, and deleting your data">
        <AboutCard />
      </Topic>
    </div>
  );
}

const LOOK_LABEL: Record<GlassMode, string> = { auto: 'Glass, automatic', on: 'Glass, always on', off: 'Solid panels' };

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function resultsSummary(model?: ModelState): string {
  if (!model) return 'Working it out…';
  if (!model.ready) {
    const r = model.readiness;
    const pct = Math.round(100 * (Math.min(1, r.days / r.daysNeeded) + Math.min(1, r.analysedMeals / r.mealsNeeded)
      + Math.min(1, r.reactions / r.reactionsNeeded)) / 3);
    return `Still learning, ${pct}% of the way`;
  }
  return model.suspects.length === 0 ? 'No links found yet' : `${count(model.suspects.length, 'food link')} found`;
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

/** End-of-day check-in. A day only counts as a day without symptoms once
 * you've said you logged everything that day; days you didn't check in
 * are left out of the analysis instead of being read as symptom-free. */
function CheckIn({ now, checkins, reactions, onLogSymptom }: {
  now: number; checkins: string[]; reactions: number[]; onLogSymptom: () => void;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [doneDay, setDoneDay] = useState<string | null>(null);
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
  const confirm = async () => {
    await db.checkins.put({ day, status: nOnDay > 0 ? 'some' : 'none', at: Date.now() });
    await noteUserWrite();
    setDoneDay(day);
    const streak = checkinStreak([...checkins, day], now);
    celebrate(btn.current, streak >= 2 ? `Checked in. ${streak} days in a row!` : 'Checked in. Nice work.');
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
