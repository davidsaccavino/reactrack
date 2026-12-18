// Unit tests for the chart helpers on the home screen.
// Run: npx tsx test/viz.test.ts
import { checkinStreak, weekGrid, packBubbles, clockPoint, clockArc, dotArray, logPos, localDay } from '../src/lib/vizData';

process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const DAY = 86400_000;
// Wednesday 16 Dec 2026, 15:00 local
const now = new Date(2026, 11, 16, 15, 0).getTime();
const day = (d: number) => localDay(now + d * DAY);

// streak
check('no check-ins: streak 0', checkinStreak([], now) === 0);
check('today + 2 before: 3', checkinStreak([day(0), day(-1), day(-2)], now) === 3);
check('through yesterday still counts', checkinStreak([day(-1), day(-2)], now) === 2);
check('gap breaks it', checkinStreak([day(0), day(-2), day(-3)], now) === 1);
check('only older days: 0', checkinStreak([day(-2), day(-3)], now) === 0);

// grid
const g = weekGrid([now, now - DAY, now - DAY + 3600_000], [now - DAY], [day(-1)], now, 4);
check('grid has 28 days', g.length === 28);
check('grid starts on a Monday', new Date(g[0].day + 'T12:00').getDay() === 1, g[0].day);
const ti = g.findIndex(c => c.today);
check('today is in the last week', ti >= 21 && ti < 28, String(ti));
check('yesterday: 2 meals, 1 symptom, checked', g[ti - 1].meals === 2 && g[ti - 1].symptoms === 1 && g[ti - 1].checked);
check('days after today are future', g.slice(ti + 1).every(c => c.future) && !g[ti].future);

// clock
const [x, y] = clockPoint(0, 10);
check('midnight at the top', Math.abs(x) < 1e-9 && Math.abs(y + 10) < 1e-9);
const [x6] = clockPoint(6, 10);
check('6 am on the right', Math.abs(x6 - 10) < 1e-9);
check('empty arc for an empty window', clockArc(5, 5, 8, 10) === '');
check('arc path starts with M', clockArc(1, 3, 8, 10).startsWith('M'));

// bubbles don't overlap
const items = Array.from({ length: 14 }, (_, i) => ({ key: `g${i}`, r: 8 + ((i * 7) % 17) }));
const b = packBubbles(items, 3);
let overlap = 0;
for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++)
  if (Math.hypot(b[i].x - b[j].x, b[i].y - b[j].y) < b[i].r + b[j].r + 3 - 1e-6) overlap++;
check('bubbles: all placed, none overlap', b.length === 14 && overlap === 0, `overlaps ${overlap}`);
check('bubbles: same input, same layout', JSON.stringify(packBubbles(items, 3)) === JSON.stringify(b));

// dots
check('dots: small n is one per meal', JSON.stringify(dotArray(3, 12)) === JSON.stringify({ dots: 12, hits: 3, perDot: 1 }));
const big = dotArray(30, 120);
check('dots: big n scales to 20', big.dots === 20 && big.hits === 5 && big.perDot === 6);

// log scale
check('logPos: 1 in the middle of 1/4..4', Math.abs(logPos(1, 0.25, 4) - 0.5) < 1e-9);
check('logPos clamps', logPos(100, 0.25, 4) === 1 && logPos(0, 0.25, 4) === 0);

if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('all viz tests passed');
