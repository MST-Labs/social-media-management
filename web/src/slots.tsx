import { X } from 'lucide-react';
import { useState } from 'react';
import { api, toast, useAction } from './api.ts';
import type { Brand } from './app.tsx';
import { Btn, Check, Dialog, Field } from './ui.tsx';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** Fills in the next regular posting time that is still free. */
export function NextFree({ brandId, onPick }: { brandId: string; onPick: (at: string) => void }) {
  const { run, busy } = useAction();
  return (
    <Btn
      busy={busy}
      onClick={() =>
        run(async () => {
          const r = await api<{ at: string | null }>('GET', '/slots/next?brandId=' + brandId);
          if (r.at) onPick(r.at);
          else toast('You have no posting times yet. Open the Calendar page and press "Posting times".', 'bad');
        })
      }
    >
      Next free time
    </Btn>
  );
}
export function SlotsDialog({ brand, onClose }: { brand: Brand; onClose: () => void }) {
  const [l, set] = useState(brand.slots),
    [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]),
    [time, setTime] = useState('09:00'),
    { run, busy } = useAction(),
    times = [...new Set(l.map(s => s.time))].sort();
  return (
    <Dialog title="Your posting times" onClose={onClose}>
      <p>
        Choose the moments at which you usually post. "Next free time" then picks the first one without a post. Nothing is posted by itself.
      </p>
      {times.length ? (
        <ul className="list">
          {times.map(t => (
            <li key={t} className="row between">
              <span className="grow">
                <b className="num">{t}</b>{' '}
                {l
                  .filter(s => s.time === t)
                  .sort((a, b) => a.day - b.day)
                  .map(s => DAYS[s.day - 1]!.slice(0, 3))
                  .join(', ')}
              </span>
              <button
                type="button"
                className="btn icon plain"
                aria-label={`Remove ${t}`}
                onClick={() => set(o => o.filter(s => s.time !== t))}
              >
                <X size={18} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="soft">No posting times yet.</p>
      )}
      <fieldset>
        <legend>Add a time on these days</legend>
        <div className="row">
          {DAYS.map((d, i) => (
            <Check key={d} checked={days.includes(i + 1)} onChange={v => setDays(o => (v ? [...o, i + 1] : o.filter(x => x !== i + 1)))}>
              {d.slice(0, 3)}
            </Check>
          ))}
        </div>
      </fieldset>
      <div className="row" style={{ alignItems: 'end' }}>
        <Field label="Time">{f => <input className="in" type="time" {...f} value={time} onChange={e => setTime(e.target.value)} />}</Field>
        <Btn
          disabled={!time || !days.length}
          onClick={() => set(o => [...o.filter(s => s.time !== time || !days.includes(s.day)), ...days.map(day => ({ day, time }))])}
        >
          Add this time
        </Btn>
      </div>
      <div className="row">
        <Btn
          tone="main"
          busy={busy}
          onClick={() => run(() => api('PATCH', '/brands/' + brand.id, { slots: l }), 'Posting times saved.').then(ok => ok && onClose())}
        >
          Save
        </Btn>
        <Btn tone="plain" onClick={onClose}>
          Cancel
        </Btn>
      </div>
    </Dialog>
  );
}
