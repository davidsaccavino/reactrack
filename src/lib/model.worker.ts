// Trains the trigger model off the main thread: the permutation test scores
// up to ~200 day-shifts per symptom class, which can take a few hundred ms
// for a long history on a slow phone.
import { trainModel } from './inference';
import type { EatEvent, ReactionEvent, CheckIn } from '../types';

interface Req { id: number; eats: EatEvent[]; reactions: ReactionEvent[]; checkins: CheckIn[]; checkGroups?: string[] }

self.onmessage = (ev: MessageEvent<Req>) => {
  const { id, eats, reactions, checkins, checkGroups } = ev.data;
  try {
    (self as unknown as Worker).postMessage({ id, model: trainModel(eats, reactions, checkins, checkGroups ?? []) });
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, error: String(e) });
  }
};
