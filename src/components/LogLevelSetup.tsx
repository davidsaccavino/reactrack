import { useState } from 'react';
import { setMeta } from '../db';
import { LEVEL_INFO, LOG_LEVELS, LOG_LEVEL_KEY, levelAccuracyLine, type LogLevel } from '../lib/logLevel';
import { PageHead } from './Icon';

/**
 * Pick how much to log each day: at first launch (full screen) and from
 * Your data. Each level says what it asks for and how much it finds next to
 * the lightest one, measured on simulated users.
 */
export default function LogLevelSetup({ current, firstRun, onDone }: {
  current?: LogLevel; firstRun?: boolean; onDone?: () => void;
}) {
  const [pick, setPick] = useState<LogLevel>(current ?? 'standard');
  const [saving, setSaving] = useState(false);
  const save = async (level: LogLevel) => {
    setSaving(true);
    await setMeta(LOG_LEVEL_KEY, level);
    setSaving(false);
    onDone?.();
  };
  const list = (
    <div className="choice-list" role="radiogroup" aria-label="How much to log each day">
      {LOG_LEVELS.map(l => (
        <button key={l} role="radio" aria-checked={pick === l} className={`choice${pick === l ? ' sel' : ''}`}
          onClick={() => { setPick(l); if (!firstRun) void save(l); }}>
          <b>{LEVEL_INFO[l].name}</b>
          <span className="small">{LEVEL_INFO[l].asks}</span>
          <span className="small muted">{levelAccuracyLine(l)}</span>
        </button>
      ))}
    </div>
  );
  if (!firstRun) {
    return (
      <div className="card">
        <p className="muted small">
          This only changes which questions ReacTrack asks you. Everything you've already logged still counts, and you
          can switch at any time.
        </p>
        {list}
      </div>
    );
  }
  return (
    <div className="setup full">
      <PageHead title="How much do you want to log each day?"
        sub="More detail finds more, and sooner. Pick what you can keep up; you can change it any time in Your data." />
      {list}
      <p className="muted small">{LEVEL_NOTE}</p>
      <div className="sticky-actions stack">
        <button className="primary" disabled={saving} onClick={() => save(pick)}>Use {LEVEL_INFO[pick].name}</button>
      </div>
    </div>
  );
}

const LEVEL_NOTE = 'Figures are from simulated people who logged every day for 8 weeks, each with one planted cause or none. Links to the wrong thing were about as rare at every level, 6 to 7 in 100. Your own results depend on your days.';
