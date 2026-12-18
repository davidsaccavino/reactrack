// The home screen's charts. Hand-drawn SVG and CSS, no chart library: every
// value animates with a CSS transition, so a new log moves the picture
// instead of redrawing it.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { EatEvent, GroupSummary, ReactionEvent } from '../types';
import { symptomDef } from '../types';
import type { Range } from '../lib/stats';
import { fmtTimes } from '../lib/stats';
import { reducedMotion } from '../lib/feel';
import {
  bubbleBounds, clockArc, clockPoint, dotArray, hourOfDay, logPos, packBubbles, type DayCell,
} from '../lib/vizData';
import Icon from './Icon';

/** A number that counts up to its new value. */
export function useCountUp(value: number, ms = 900): number {
  const [shown, setShown] = useState(reducedMotion() ? value : 0);
  const from = useRef(shown);
  useEffect(() => {
    if (reducedMotion()) { setShown(value); return; }
    const start = performance.now(), a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms);
      const v = a + (value - a) * (1 - Math.pow(1 - p, 3));
      setShown(v);
      from.current = v;
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

export function CountUp({ value, decimals = 0 }: { value: number; decimals?: number }) {
  const v = useCountUp(value);
  return <span className="num">{v.toFixed(decimals)}</span>;
}

/** Turns true one frame after mount, so CSS transitions animate from zero. */
function useMounted(): boolean {
  const [m, setM] = useState(false);
  useEffect(() => { const r = requestAnimationFrame(() => setM(true)); return () => cancelAnimationFrame(r); }, []);
  return m;
}

// ---------- learning rings ----------

export interface RingPart { value: number; color: string; label: string; count: string }

/** Concentric progress rings, one per thing still needed. */
export function Rings({ parts, size = 132 }: { parts: RingPart[]; size?: number }) {
  const mounted = useMounted();
  const stroke = 11, gap = 4;
  const pct = Math.round(100 * Math.min(...parts.map(p => p.value)));
  return (
    <div className="rings">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
        aria-label={parts.map(p => `${p.label}: ${p.count}`).join(', ')}>
        {parts.map((p, i) => {
          const r = size / 2 - stroke / 2 - i * (stroke + gap);
          const c = 2 * Math.PI * r;
          const v = mounted ? Math.min(1, Math.max(0, p.value)) : 0;
          return (
            <g key={p.label} transform={`rotate(-90 ${size / 2} ${size / 2})`}>
              <circle className="ring-track" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} />
              <circle className="ring-arc" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={p.color}
                strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c}
                strokeDashoffset={c * (1 - Math.max(v, 0.001))}
                style={{ transitionDelay: `${i * 120}ms` }} />
            </g>
          );
        })}
        <text className="ring-center" x="50%" y="50%" textAnchor="middle" dominantBaseline="central">
          {pct}%
        </text>
      </svg>
      <div className="ring-legend">
        {parts.map(p => (
          <div key={p.label}><i style={{ background: p.color }} />{p.label}<b>{p.count}</b></div>
        ))}
      </div>
    </div>
  );
}

// ---------- comparisons: dots, multiplier, range ----------

/** One dot per meal (or per equal share of meals); filled = followed by a symptom. */
export function CompareDots({ label, k, n, tone }: { label: string; k: number; n: number; tone: 'focus' | 'base' }) {
  const mounted = useMounted();
  const { dots, hits, perDot } = dotArray(k, n);
  return (
    <div className="compare-row">
      <div className="cr-label"><span>{label}</span><span>{k} of {n}</span></div>
      <div className={`dots ${tone}`} style={{ '--cols': dots <= 20 ? dots : Math.ceil(dots / 2) } as CSSProperties} role="img" aria-label={`${label}: ${k} of ${n} followed by symptoms`}>
        {Array.from({ length: dots }, (_, i) => (
          <i key={i} className={mounted && i < hits ? 'hit' : ''}
            style={{ transitionDelay: `${Math.min(i, 40) * 18}ms`, transform: mounted ? 'scale(1)' : 'scale(0.4)' }} />
        ))}
      </div>
      {perDot > 1 && <div className="cr-scale">Each dot is about {Math.round(perDot)} meals</div>}
    </div>
  );
}

/** Link strength as 1 to 3 filled bars. */
/** "Link strength" with rising bars, like a signal meter, and the word under it. */
export function StrengthScale({ level, word }: { level: 1 | 2 | 3; word: string }) {
  return (
    <div className="strength" role="img" aria-label={`Link strength: ${word}, ${level} of 3`}>
      <span className="strength-k">Link strength</span>
      <span className="strength-bars" aria-hidden="true">
        {[1, 2, 3].map(i => <i key={i} className={i <= level ? 'on' : ''} style={{ height: 6 + i * 5 }} />)}
      </span>
      <span className="strength-v">{word}</span>
    </div>
  );
}

/** "2.5×" with its likely range drawn on a log scale, with "same as usual" (×1) marked. */
export function TimesStrip({ ratio }: { ratio: Range }) {
  const mounted = useMounted();
  const est = useCountUp(Number.isFinite(ratio.est) ? ratio.est : 1);
  if (!Number.isFinite(ratio.est)) return null;
  const lo = 0.5, hi = Math.min(30, Math.max(4, ratio.hi * 1.25));
  const x = (v: number) => `${(mounted ? logPos(v, lo, hi) : logPos(1, lo, hi)) * 100}%`;
  const ticks = [1, 2, 4, 8, 16].filter(t => t <= hi);
  return (
    <div>
      <div className="multiplier">
        <span className="mx">{fmtTimes(est)}×</span>
        <span className="mx-cap">as often, likely {fmtTimes(ratio.lo)} to {fmtTimes(ratio.hi)} times</span>
      </div>
      <div className="range-strip" aria-hidden="true">
        <div className="rs-axis" />
        <div className="rs-one" style={{ left: `${logPos(1, lo, hi) * 100}%` }} />
        <div className="rs-band" style={{ left: x(Math.max(lo, ratio.lo)), width: mounted
          ? `${(logPos(Math.min(hi, ratio.hi), lo, hi) - logPos(Math.max(lo, ratio.lo), lo, hi)) * 100}%` : '0%' }} />
        <div className="rs-dot" style={{ left: x(Math.min(hi, Math.max(lo, ratio.est))) }} />
      </div>
      <div className="range-ticks" aria-hidden="true">
        {ticks.map(t => <span key={t} style={{ left: `${logPos(t, lo, hi) * 100}%` }}>{t === 1 ? 'same' : `×${t}`}</span>)}
      </div>
    </div>
  );
}

// ---------- four-week strip ----------

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/** Four weeks of days: color depth = meals logged, check = checked in, dot = symptoms. */
export function WeekStrip({ cells }: { cells: DayCell[] }) {
  const maxMeals = Math.max(3, ...cells.map(c => c.meals));
  return (
    <div>
      <div className="strip-head" aria-hidden="true">{WEEKDAYS.map((d, i) => <span key={i}>{d}</span>)}</div>
      <div className="strip">
        {cells.map((c, i) => {
          const a = c.future ? 0 : c.meals / maxMeals;
          const label = `${c.day}: ${c.meals} meals, ${c.symptoms} symptoms${c.checked ? ', checked in' : ''}`;
          return (
            <div key={c.day} className={`cell${c.today ? ' today' : ''}`} title={label} aria-label={label} role="img"
              style={{
                animationDelay: `${i * 14}ms`,
                background: a > 0 ? `color-mix(in srgb, var(--meal) ${Math.round(18 + a * 62)}%, transparent)` : undefined,
                opacity: c.future ? 0.35 : 1,
              }}>
              {c.checked && <span className="ck" style={a > 0.5 ? { color: '#fff' } : undefined}><Icon name="check" size={14} /></span>}
              {c.symptoms > 0 && <span className="sym" />}
            </div>
          );
        })}
      </div>
      <div className="viz-legend">
        <span><i style={{ background: 'var(--meal)' }} />Meals</span>
        <span><i style={{ background: 'var(--symptom)' }} />Symptoms</span>
        <span><Icon name="check" size={12} />Checked in</span>
      </div>
    </div>
  );
}

// ---------- today's clock ----------

const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });

/**
 * Today on a 24-hour dial: meals as blue dots, symptoms as pink ones. A
 * symptom shades the stretch of the day when the food that could have caused
 * it was eaten, so the meals it's linked to sit inside the shading.
 */
export function DayClock({ eats, reactions, now }: { eats: EatEvent[]; reactions: ReactionEvent[]; now: number }) {
  const S = 220, c = S / 2;
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  const todayEats = eats.filter(e => e.timestamp >= t0 && e.timestamp <= now);
  const todayRx = reactions.filter(r => r.timestamp >= t0 && r.timestamp <= now);
  const nowH = hourOfDay(now);
  const [hx, hy] = clockPoint(nowH, 92, c, c);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      <svg className="clock" width={S * 0.78} height={S * 0.78} viewBox={`0 0 ${S} ${S}`} role="img"
        aria-label={`Today: ${todayEats.length} meals and ${todayRx.length} symptoms logged`} style={{ flex: 'none' }}>
        <circle className="face" cx={c} cy={c} r={98} />
        {todayRx.map(r => {
          const [w0, w1] = symptomDef(r.symptom).windowHours;
          const h = hourOfDay(r.timestamp);
          const d = clockArc(h - w1, h - w0, 48, 98, c, c);
          return d ? <path key={`w${r.id}`} className="window" d={d} /> : null;
        })}
        {[0, 6, 12, 18].map(h => {
          const [x, y] = clockPoint(h, 108, c, c);
          return <text key={h} x={x} y={y} textAnchor="middle" dominantBaseline="central">{hourLabel(h)}</text>;
        })}
        {Array.from({ length: 24 }, (_, h) => {
          const [x0, y0] = clockPoint(h, 94, c, c), [x1, y1] = clockPoint(h, h % 6 ? 90 : 86, c, c);
          return <line key={h} x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--outline)" strokeWidth={h % 6 ? 1 : 2} />;
        })}
        <line className="hand" x1={c} y1={c} x2={hx} y2={hy} strokeWidth={2.5} strokeLinecap="round" />
        <circle cx={c} cy={c} r={4} fill="var(--primary)" />
        {todayEats.map((e, i) => {
          const [x, y] = clockPoint(hourOfDay(e.timestamp), 76, c, c);
          return <circle key={`e${e.id}`} className="mark" cx={x} cy={y} r={7} fill="var(--meal)"
            stroke="var(--glass-strong)" strokeWidth={2.5} style={{ animationDelay: `${i * 60}ms` }} />;
        })}
        {todayRx.map((r, i) => {
          const [x, y] = clockPoint(hourOfDay(r.timestamp), 60, c, c);
          return <circle key={`r${r.id}`} className="mark" cx={x} cy={y} r={5 + r.severity * 2} fill="var(--symptom)"
            stroke="var(--glass-strong)" strokeWidth={2.5} style={{ animationDelay: `${200 + i * 60}ms` }} />;
        })}
      </svg>
      <div style={{ flex: 1, display: 'grid', gap: 12 }}>
        <BigStat icon="meal" tone="meal" value={todayEats.length} label={todayEats.length === 1 ? 'meal' : 'meals'} />
        <BigStat icon="bolt" tone="symptom" value={todayRx.length} label={todayRx.length === 1 ? 'symptom' : 'symptoms'} />
        {todayRx.length > 0 && <div className="muted small">Shading: when the food behind each symptom was likely eaten.</div>}
      </div>
    </div>
  );
}

function BigStat({ icon, tone, value, label }: { icon: 'meal' | 'bolt'; tone: 'meal' | 'symptom'; value: number; label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span className={`card-icon ${tone}`}><Icon name={icon} size={20} /></span>
      <span style={{ fontSize: '1.7rem', fontWeight: 850, letterSpacing: -0.5 }}><CountUp value={value} /></span>
      <span className="muted">{label}</span>
    </div>
  );
}

// ---------- foods eaten ----------

function mix(a: [number, number, number], b: [number, number, number], t: number) {
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}
const SKY: [number, number, number] = [58, 140, 214];
const ORCHID: [number, number, number] = [194, 54, 143];

/**
 * Every food group eaten, as a bubble: bigger = eaten more often, pinker =
 * a bigger share of those meals had a symptom afterwards. Linked foods get a
 * ring. Descriptive only: color alone isn't a link.
 */
export function FoodBubbles({ groups, linked }: { groups: GroupSummary[]; linked: Set<string> }) {
  const shown = groups.filter(g => g.nExposed > 0).sort((a, b) => b.nExposed - a.nExposed).slice(0, 14);
  if (shown.length === 0) return null;
  const maxN = Math.max(...shown.map(g => g.nExposed));
  const items = shown.map(g => ({ key: g.group, r: 14 + 30 * Math.sqrt(g.nExposed / maxN) }));
  const layout = packBubbles(items, 3);
  const box = bubbleBounds(layout, 6);
  const byKey = new Map(shown.map(g => [g.group, g]));
  return (
    <div>
      <svg className="bubbles" viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} width="100%" role="img"
        aria-label={shown.map(g => `${g.label}: ${g.nExposed} meals, ${g.nExposedFollowed} followed by symptoms`).join('; ')}
        style={{ maxHeight: 300, display: 'block' }}>
        {layout.map((b, i) => {
          const g = byKey.get(b.key)!;
          const share = g.nExposed ? g.nExposedFollowed / g.nExposed : 0;
          const name = g.label.replace(/\s*\(.*\)$/, '');
          const fit = Math.floor((b.r * 2 - 6) / 6.2);
          const text = name.length > fit ? `${name.slice(0, Math.max(3, fit - 1))}…` : name;
          return (
            <g key={b.key} className="bub" style={{ transform: `translate(${b.x}px, ${b.y}px)`, transitionDelay: `${i * 30}ms` }}>
              <title>{`${g.label}: ${g.nExposed} meals, ${g.nExposedFollowed} followed by symptoms`}</title>
              <circle r={b.r} fill={mix(SKY, ORCHID, Math.min(1, share * 1.6))} opacity={0.92} />
              {linked.has(b.key) && <circle r={b.r + 3} fill="none" stroke="var(--symptom)" strokeWidth={2.5} strokeDasharray="4 3" />}
              {b.r >= 20 && <text textAnchor="middle" dominantBaseline="central" fill="#fff"
                fontSize={Math.min(12, b.r / 2.6)}>{text}</text>}
            </g>
          );
        })}
      </svg>
      <div className="viz-legend">
        <span>Bigger: eaten more</span>
        <span><i style={{ background: mix(SKY, ORCHID, 0) }} /><i style={{ background: mix(SKY, ORCHID, 1) }} />Pinker: symptoms after more often</span>
        <span><i style={{ border: '2px dashed var(--symptom)', background: 'transparent' }} />Linked food</span>
      </div>
    </div>
  );
}
