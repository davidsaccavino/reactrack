import { useState } from 'react';
import { saveKnownAllergies } from '../db';
import {
  COMMON_ALLERGIES, COMMON_SENSITIVITIES, allergyName, fromFreeText, groupName,
  type AllergyKind, type KnownAllergy,
} from '../lib/allergies';
import Icon, { PageHead } from './Icon';

type Draft = Omit<KnownAllergy, 'kind'> & { kind?: AllergyKind };

/**
 * Asks which allergies or sensitivities the user already has, and whether a
 * doctor diagnosed each one. Used at first launch and from Settings.
 */
export default function AllergySetup({ initial, firstRun, onDone }: {
  initial: KnownAllergy[]; firstRun?: boolean; onDone: () => void;
}) {
  const [list, setList] = useState<Draft[]>(initial);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);

  const has = (id: string) => list.some(a => a.id === id);
  const toggle = (group: string) => setList(l => has(group)
    ? l.filter(a => a.id !== group)
    : [...l, { id: group, group }]);
  const addTyped = () => {
    const add = fromFreeText(typed, 'suspected').map(({ kind: _k, ...a }) => a as Draft);
    setList(l => [...l, ...add.filter(a => !l.some(x => x.id === a.id))]);
    setTyped('');
  };
  const setKind = (id: string, kind: AllergyKind) => setList(l => l.map(a => a.id === id ? { ...a, kind } : a));
  const undecided = list.filter(a => !a.kind).length;

  const save = async (items: Draft[]) => {
    setSaving(true);
    await saveKnownAllergies(items.filter((a): a is KnownAllergy => !!a.kind));
    setSaving(false);
    onDone();
  };

  return (
    <div className={`setup${firstRun ? ' full' : ''}`}>
      <PageHead
        title={firstRun ? 'Any food allergies or intolerances?' : 'Your allergies & sensitivities'}
        sub="ReacTrack warns you when a product you scan has them in it. You can change this any time in Settings." />

      <h2>Common allergies</h2>
      <div className="chips">
        {COMMON_ALLERGIES.map(g => (
          <button key={g} className={`chip${has(g) ? ' sel' : ''}`} onClick={() => toggle(g)}>
            {has(g) && <Icon name="check" size={16} />}{groupName(g)}
          </button>
        ))}
      </div>
      <h2>Intolerances & sensitivities</h2>
      <div className="chips">
        {COMMON_SENSITIVITIES.map(g => (
          <button key={g} className={`chip${has(g) ? ' sel' : ''}`} onClick={() => toggle(g)}>
            {has(g) && <Icon name="check" size={16} />}{groupName(g)}
          </button>
        ))}
      </div>
      <form className="row" style={{ marginBottom: 8 }} onSubmit={e => { e.preventDefault(); if (typed.trim()) addTyped(); }}>
        <input value={typed} onChange={e => setTyped(e.target.value)} placeholder="Something else? e.g. kiwi, lactose" />
        <button className="secondary" style={{ maxWidth: 96 }} type="submit" disabled={!typed.trim()}>Add</button>
      </form>

      {list.length > 0 && <>
        <h2>For each one, did a doctor diagnose it?</h2>
        <p className="section-note">
          <b>Diagnosed</b> ones are always flagged and never tested. <b>I think so</b> ones are flagged too, and
          ReacTrack checks your logs to see whether they really go with your symptoms.
        </p>
        <div className="card tight">
          {list.map(a => (
            <div className="allergy-row" key={a.id}>
              <div className="ar-top">
                <span>{a.group ? groupName(a.group) : allergyName({ ...a, kind: 'suspected' })}</span>
                <button className="timeline-del" aria-label="Remove" onClick={() => setList(l => l.filter(x => x.id !== a.id))}>
                  <Icon name="close" size={20} />
                </button>
              </div>
              <div className="seg small" style={{ marginBottom: 0 }}>
                <button className={a.kind === 'diagnosed' ? 'sel' : ''} onClick={() => setKind(a.id, 'diagnosed')}>Diagnosed by a doctor</button>
                <button className={a.kind === 'suspected' ? 'sel' : ''} onClick={() => setKind(a.id, 'suspected')}>I think so</button>
              </div>
            </div>
          ))}
        </div>
      </>}

      <div className="sticky-actions stack">
        {undecided > 0 && <div className="muted small" style={{ textAlign: 'center' }}>
          Pick "Diagnosed" or "I think so" for {undecided === 1 ? 'the one left' : `the ${undecided} left`}.
        </div>}
        <button className="primary" disabled={saving || undecided > 0}
          onClick={() => save(list)}>
          {list.length ? 'Save' : firstRun ? "I don't have any" : 'Save'}
        </button>
        {!firstRun && <button className="secondary" onClick={onDone}>Cancel</button>}
        {firstRun && list.length > 0 && <button className="text" onClick={() => save([])}>Skip for now</button>}
      </div>
    </div>
  );
}
