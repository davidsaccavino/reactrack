// ---------- Core domain types ----------

export interface IngredientInfo {
  id: string;            // OFF taxonomy id (e.g. "en:wheat-flour") or slugified text
  text: string;          // display text
  rank: number;          // 0-based position in ingredient list
  percentEstimate?: number; // OFF-provided percent estimate, if any
  massFrac: number;      // final estimated mass fraction (0..1)
  groups: string[];      // canonical trigger-group keys
  estimateSource: 'off' | 'rank-model';
}

export interface Nutriments {
  energyKcal100g?: number;
  fat100g?: number;
  saturatedFat100g?: number;
  carbs100g?: number;
  sugars100g?: number;
  fiber100g?: number;
  protein100g?: number;
  salt100g?: number;
}

export interface Product {
  barcode: string;       // primary key
  name: string;
  brand?: string;
  imageUrl?: string;
  servingGrams?: number; // parsed serving size, if known
  ingredients: IngredientInfo[];
  allergenTags: string[];  // OFF "en:milk" style tags
  nutriments: Nutriments;
  ingredientsText?: string; // raw text as printed
  fetchedAt: number;
  source: 'off' | 'manual';
}

export interface EatEvent {
  id?: number;
  barcode: string;
  productName: string;
  timestamp: number;       // when eaten (ms epoch)
  portionGrams: number;    // estimated grams consumed
  exposures: Record<string, number>; // trigger group -> grams
}

export type SymptomKey =
  | 'bloating' | 'gas' | 'stomach_pain' | 'nausea' | 'reflux'
  | 'diarrhea' | 'constipation'
  | 'hives' | 'rash' | 'itching' | 'swelling'
  | 'headache' | 'fatigue' | 'other';

export interface ReactionEvent {
  id?: number;
  timestamp: number;   // symptom onset (ms epoch)
  symptom: SymptomKey;
  severity: 1 | 2 | 3; // mild / moderate / severe
  notes?: string;
}

export interface SymptomDef {
  key: SymptomKey;
  label: string;
  // plausible time from ingestion to onset, hours [min, max]
  windowHours: [number, number];
}

// Onset windows are the attribution lookback: a reaction at time T is
// linked to eat events in [T - maxH, T - minH].
export const SYMPTOMS: SymptomDef[] = [
  { key: 'hives',        label: 'Hives',          windowHours: [0.15, 3] },
  { key: 'swelling',     label: 'Swelling',       windowHours: [0.15, 3] },
  { key: 'itching',      label: 'Itching',        windowHours: [0.15, 6] },
  { key: 'rash',         label: 'Rash',           windowHours: [0.5, 24] },
  { key: 'nausea',       label: 'Nausea',         windowHours: [0.15, 6] },
  { key: 'reflux',       label: 'Reflux / heartburn', windowHours: [0.15, 4] },
  { key: 'stomach_pain', label: 'Stomach pain',   windowHours: [0.25, 8] },
  { key: 'bloating',     label: 'Bloating',       windowHours: [0.5, 10] },
  { key: 'gas',          label: 'Gas',            windowHours: [0.5, 12] },
  { key: 'diarrhea',     label: 'Diarrhea',       windowHours: [0.5, 12] },
  { key: 'constipation', label: 'Constipation',   windowHours: [8, 48] },
  { key: 'headache',     label: 'Headache',       windowHours: [0.5, 12] },
  { key: 'fatigue',      label: 'Fatigue / brain fog', windowHours: [0.5, 12] },
  { key: 'other',        label: 'Other',          windowHours: [0.25, 24] },
];

export const symptomDef = (k: SymptomKey): SymptomDef =>
  SYMPTOMS.find(s => s.key === k) ?? SYMPTOMS[SYMPTOMS.length - 1];

// ---------- Inference output types ----------

export interface GroupStats {
  group: string;
  label: string;
  nExposed: number;      // eat events containing this group
  nExposedReacted: number;
  nUnexposed: number;
  nUnexposedReacted: number;
  pExposed: number;      // Jeffreys posterior mean
  ciLow: number;         // 95% Jeffreys interval on p(reaction | exposed)
  ciHigh: number;
  baseline: number;      // p(reaction | not exposed), Jeffreys mean
  relativeRisk: number;
  lrWeight: number;      // logistic regression weight (dose-scaled feature)
  suspicion: 'high' | 'possible' | 'unclear' | 'unlikely';
}

export interface ModelState {
  trainedAt: number;
  nEvents: number;
  nReactedEvents: number;
  ready: boolean;        // enough data to score products
  weights: Record<string, number>; // group -> LR weight
  bias: number;
  featScale: Record<string, number>; // per-feature standardization
  groupStats: GroupStats[];
  baselineRate: number;
}

export interface RiskAssessment {
  status: 'insufficient-data' | 'ok';
  probability?: number;      // p(reaction | eating one serving)
  relative?: number;         // probability / baseline
  verdict?: 'low' | 'caution' | 'high';
  contributors: { group: string; label: string; grams: number; contribution: number; stats?: GroupStats }[];
  eventsLogged: number;
  reactionsLogged: number;
}
