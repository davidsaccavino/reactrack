// Trains the trigger model off the main thread: the permutation test scores
// up to ~200 day-shifts per symptom class, which can take a few hundred ms
// for a long history on a slow phone.
import { trainModel } from './inference';
import { setCustomSymptoms, type EatEvent, type ReactionEvent, type CheckIn, type CustomSymptom, type SleepTimes } from '../types';

interface Req {
  id: number; eats: EatEvent[]; reactions: ReactionEvent[]; checkins: CheckIn[]; checkGroups?: string[];
  customSymptoms?: CustomSymptom[]; sleep?: SleepTimes;
}

self.onmessage = (ev: MessageEvent<Req>) => {
  const { id, eats, reactions, checkins, checkGroups, customSymptoms, sleep } = ev.data;
  try {
    // the worker has its own copy of the symptom list: the person's own ones decide their kind and window
    setCustomSymptoms(customSymptoms);
    (self as unknown as Worker).postMessage({ id, model: trainModel(eats, reactions, checkins, checkGroups ?? [], { sleep }) });
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, error: String(e) });
  }
};
