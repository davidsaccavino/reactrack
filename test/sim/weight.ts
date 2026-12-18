// Synthetic people for testing the weight trend, expenditure estimate and
// adaptive target. Deterministic: the same seed gives the same person.
//
// Model, as in the nutrition plan: true expenditure starts near the
// Mifflin-St Jeor guess (the person's activity pick is off by about 10%) and
// drifts down about 5% over 12 weeks of dieting; weight is fat-mass change
// from energy balance plus water noise (SD 0.6 kg, carried over from day to
// day) and occasional salty-day jumps; logging misses whole meals on some
// days and under-counts every portion by a steady bias.
import { mulberry } from './simulate';
import { ACTIVITY_LEVELS, KCAL_PER_KG, dayString, restingRate, type BodyProfile, type WeightEntry } from '../../src/lib/energy';

export interface WeightPerson {
  profile: BodyProfile;
  startKg: number;
  bias: number;               // share of every portion left out of the log (steady)
  trueStart: number;          // true expenditure on day 0, kcal
}

export interface WeightSimOptions {
  days: number;
  startDay: number;           // day number of day 0
  bias?: [number, number];    // range of steady under-count bias
  deficit?: [number, number]; // range of planned deficit as a share of true expenditure (negative = surplus)
  driftShare?: number;        // how far true expenditure drifts down over 12 weeks of dieting
  weighProb?: number;         // chance of a weigh-in each day
  fullDayProb?: number;       // chance a day with every meal logged is marked complete
  missedMealProb?: number;    // chance of a day with a meal left out of the log
  intakeSd?: number;          // day-to-day spread of what's eaten, as a share (default 0.15)
  waterSd?: number;           // water noise SD in kg (default 0.6)
  waterPhi?: number;          // how much of yesterday's water noise carries over (default 0.5)
  saltProb?: number;          // chance of a salty day (default 0.05)
  /** Planned intake (true kcal) for a day; defaults to a fixed deficit from the start. */
  intake?: (day: number, p: WeightPerson, state: SimState) => number;
}

export interface SimState {
  trueE: number;              // today's true expenditure
  fatKg: number;              // change in fat mass since day 0
  weights: WeightEntry[];
  loggedFull: Map<number, number>;
  daily: { day: number; trueIntake: number; trueE: number; massKg: number }[];
}

export interface WeightSim extends SimState {
  person: WeightPerson;
  /** Expenditure as the person logs it on a given day: true expenditure times (1 - bias). */
  asLogged: (day: number) => number;
}

export function makePerson(seed: number, opts: Pick<WeightSimOptions, 'bias'> = {}): WeightPerson {
  const r = mulberry(seed * 7919 + 17);
  const sex = r() < 0.5 ? 'female' : 'male';
  const heightCm = sex === 'male' ? 165 + r() * 25 : 152 + r() * 23;
  const age = 20 + Math.floor(r() * 45);
  const bmi = 20 + r() * 14;
  const startKg = Math.round(bmi * (heightCm / 100) ** 2 * 10) / 10;
  const level = ACTIVITY_LEVELS[Math.floor(r() * ACTIVITY_LEVELS.length)].value;
  const profile: BodyProfile = { sex, heightCm: Math.round(heightCm), birthYear: 2026 - age, activity: level };
  const guess = restingRate(profile, startKg, 2026) * level;
  const trueStart = guess * (1 + gauss(r) * 0.1);
  const [b0, b1] = opts.bias ?? [0, 0.2];
  return { profile, startKg, bias: b0 + r() * (b1 - b0), trueStart };
}

export function simulateWeight(seed: number, opts: WeightSimOptions): WeightSim {
  const person = makePerson(seed, opts);
  const r = mulberry(seed * 104729 + 3);
  const [d0, d1] = opts.deficit ?? [-0.1, 0.25];
  const deficit = d0 + r() * (d1 - d0);
  const drift = opts.driftShare ?? 0.05;
  const weighProb = opts.weighProb ?? 0.8;
  const fullDayProb = opts.fullDayProb ?? 0.75;
  const missedProb = opts.missedMealProb ?? 0.15;
  const plan = opts.intake ?? ((_d: number, p: WeightPerson) => p.trueStart * (1 - deficit));
  const state: SimState = { trueE: person.trueStart, fatKg: 0, weights: [], loggedFull: new Map(), daily: [] };
  const trueEOn: number[] = [];
  let water = 0, salt = 0;
  // Water noise: AR(1) with day-to-day correlation 0.5 and a stationary SD of 0.6 kg.
  const phi = opts.waterPhi ?? 0.5, sdWater = opts.waterSd ?? 0.6, sdStep = sdWater * Math.sqrt(1 - phi * phi);
  for (let i = 0; i < opts.days; i++) {
    const day = opts.startDay + i;
    // Expenditure drifts with the energy gap: down while dieting, up a little while gaining.
    const dietShare = deficit > 0 ? 1 : -0.4;
    state.trueE = person.trueStart * (1 - drift * dietShare * Math.min(1, i / 84));
    trueEOn.push(state.trueE);
    const planned = plan(day, person, state);
    const trueIntake = Math.max(800, planned * (1 + gauss(r) * (opts.intakeSd ?? 0.15)));
    state.fatKg += (trueIntake - state.trueE) / KCAL_PER_KG;
    water = phi * water + gauss(r) * sdStep;
    if (r() < (opts.saltProb ?? 0.05)) salt += 0.8 + r() * 0.6;   // a salty day
    salt *= 0.5;
    const massKg = person.startKg + state.fatKg;
    state.daily.push({ day, trueIntake, trueE: state.trueE, massKg });
    if (r() < weighProb) {
      let kg = massKg + water + salt;
      if (r() < 0.01) kg *= r() < 0.5 ? 1.1 : 0.9;  // a typo or a weigh-in in boots
      state.weights.push({ day: dayString(day), kg: Math.round(kg * 10) / 10, at: day * 86_400_000 });
    }
    const missed = r() < missedProb;
    const logged = trueIntake * (1 - person.bias) * (missed ? 0.65 : 1) * (1 + gauss(r) * 0.03);
    // Days with a missed meal are rarely marked complete; most other days are.
    if (missed ? r() < 0.1 : r() < fullDayProb) state.loggedFull.set(day, Math.round(logged));
  }
  const asLogged = (day: number) => {
    const i = Math.max(0, Math.min(trueEOn.length - 1, day - opts.startDay));
    return trueEOn[i] * (1 - person.bias);
  };
  return { ...state, person, asLogged };
}

function gauss(r: () => number): number {
  let u = 0, v = 0;
  while (u === 0) u = r();
  while (v === 0) v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
