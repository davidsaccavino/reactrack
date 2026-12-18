import { useEffect, useRef, useState, type ReactNode } from 'react';
import { db, noteUserWrite } from '../db';
import type { ModelState } from '../types';
import { useCheckins, useEats, useReactions } from '../hooks';
import type { KnownAllergy } from '../lib/allergies';
import { checkinStreak, localDay, weekGrid } from '../lib/vizData';
import { celebrate } from '../lib/feel';
import Icon from '../components/Icon';
import { DayClock, FoodBubbles, WeekStrip } from '../components/viz';
import ResultsSection from './InsightsPage';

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
 * The one screen. Cards come and go, and reorder, with what matters now:
 * a first-run welcome, the day's check-in when it's due, today's clock at the
 * top after a symptom, then results, the four-week strip and the foods eaten.
 */
export default function Home({ model, allergies, onEditAllergies, onLogSymptom, onLogMeal, onScan }: {
  model?: ModelState; allergies?: KnownAllergy[]; onEditAllergies: () => void;
  onLogSymptom: () => void; onLogMeal: () => void; onScan: () => void;
}) {
  const eats = useEats();
  const reactions = useReactions();
  const checkins = useCheckins();
  const now = useNow();
  if (!eats || !reactions || !checkins) return null;

  const empty = eats.length === 0 && reactions.length === 0;
  const recentSymptom = reactions.some(r => now - r.timestamp < 12 * 3600_000 && r.timestamp <= now);
  const startToday = new Date(now).setHours(0, 0, 0, 0);
  const anyToday = eats.some(e => e.timestamp >= startToday) || reactions.some(r => r.timestamp >= startToday);
  const days = checkins.map(c => c.day);
  const streak = checkinStreak(days, now);
  const cells = weekGrid(eats.map(e => e.timestamp), reactions.map(r => r.timestamp), days, now);
  const linked = new Set((model?.suspects ?? []).flatMap(s => s.groups));

  const today = anyToday && (
    <Section key="today" icon="clock" title="Today">
      <DayClock eats={eats} reactions={reactions} now={now} />
    </Section>
  );

  return (
    <div className="feed">
      {empty && <Welcome onScan={onScan} onLogMeal={onLogMeal} onLogSymptom={onLogSymptom} />}
      <CheckIn now={now} checkins={days} reactions={reactions.map(r => r.timestamp)} onLogSymptom={onLogSymptom} />
      {recentSymptom && today}
      {!empty && <ResultsSection model={model} allergies={allergies} onEditAllergies={onEditAllergies} />}
      {!empty && (
        <Section icon="flame" title="Your last four weeks"
          aside={streak > 0 ? <span className="streak static"><Icon name="flame" size={16} />{streak} day{streak === 1 ? '' : 's'}</span> : undefined}>
          <WeekStrip cells={cells} />
          <div className="muted small" style={{ marginTop: 8 }}>
            {streak >= 2 ? `${streak} check-ins in a row. Each one makes your results more reliable.`
              : 'Check in each evening to build a streak. Only checked-in days count as days without symptoms.'}
          </div>
        </Section>
      )}
      {!recentSymptom && today}
      {model && model.groups.some(g => g.nExposed > 0) && (
        <Section icon="meal" title="What you eat">
          <FoodBubbles groups={model.groups} linked={linked} />
        </Section>
      )}
    </div>
  );
}

function Section({ icon, title, aside, children }: {
  icon: 'clock' | 'flame' | 'meal'; title: string; aside?: ReactNode; children: ReactNode;
}) {
  return (
    <div className="card appear">
      <div className="card-head">
        <span className={`card-icon${icon === 'meal' ? ' meal' : ''}`}><Icon name={icon} size={20} /></span>
        <h3 style={{ flex: 1 }}>{title}</h3>
        {aside}
      </div>
      {children}
    </div>
  );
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
