import { useState } from 'react';
import { api, moment, useAction, useApi, zoneName } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Automation } from '../types.ts';
import { Btn, Check, Empty, Field, Head, Load, Pick } from '../ui.tsx';

const KINDS = [
  ['research', 'Read all sources and look for new topics'],
  ['content_run', 'Let the AI team prepare a post for your approval'],
  ['feed_drafts', 'Prepare posts from new articles in your feeds'],
  ['evergreen', 'Offer an older evergreen post for approval again'],
  ['metrics', 'Read real results and look for lessons'],
  ['inbox', 'Fetch new comments and messages'],
] as const;
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const plan = (s: Automation['schedule']) =>
  s.type === 'every'
    ? `every ${s.minutes! >= 60 && s.minutes! % 60 === 0 ? s.minutes! / 60 + ' hour(s)' : s.minutes + ' minutes'}`
    : `at ${s.time}${s.days?.length ? ' on ' + s.days.map(d => DAYS[d - 1]).join(', ') : ' every day'}`;
export default function Automations({ brand }: { brand: Brand }) {
  const l = useApi<Automation[]>('/automations?brandId=' + brand.id, 10_000),
    { run, busy } = useAction(),
    [kind, setKind] = useState<(typeof KINDS)[number][0]>('research'),
    [type, setType] = useState<'daily' | 'every'>('daily'),
    [time, setTime] = useState('08:00'),
    [min, setMin] = useState<'15' | '60' | '360'>('60'),
    [days, setDays] = useState<number[]>([]);
  return (
    <div className="stack">
      <Head
        title="Automations"
        about="Jobs that run by themselves while Social Media Management is open. None of them can publish: they prepare work and you approve it."
      />
      <div className="two">
        <Load from={l}>
          {a =>
            a.length ? (
              <section className="panel">
                <ul className="list">
                  {a.map(x => (
                    <li key={x.id} className="stack tight">
                      <div className="row between">
                        <div className="grow">
                          <b>{x.name}</b>
                          <br />
                          <span className="soft">
                            Runs {plan(x.schedule)}. Next: {x.enabled ? moment(x.nextRunAt) : 'paused'}
                          </span>
                        </div>
                        <span
                          className={'tag ' + (!x.enabled ? 'warn' : x.lastStatus === 'failed' ? 'bad' : x.lastStatus === 'ok' ? 'ok' : '')}
                        >
                          {!x.enabled
                            ? 'Paused'
                            : x.lastStatus === 'failed'
                              ? 'Last run failed'
                              : x.lastStatus === 'ok'
                                ? 'Works'
                                : 'Not run yet'}
                        </span>
                      </div>
                      {x.lastMessage && (
                        <p>
                          {moment(x.lastRunAt)}: {x.lastMessage}
                        </p>
                      )}
                      <div className="row">
                        <Btn
                          busy={busy}
                          onClick={() =>
                            run(async () => {
                              const r = await api<Automation>('POST', `/automations/${x.id}/run`);
                              if (r.lastStatus === 'failed') throw new Error(r.lastMessage);
                            }, 'Finished.')
                          }
                        >
                          Run now<span className="sr"> {x.name}</span>
                        </Btn>
                        <Btn
                          busy={busy}
                          onClick={() =>
                            run(
                              () => api('PATCH', '/automations/' + x.id, { enabled: !x.enabled }),
                              x.enabled ? 'Paused.' : 'Active again.',
                            )
                          }
                        >
                          {x.enabled ? 'Pause' : 'Continue'}
                          <span className="sr"> {x.name}</span>
                        </Btn>
                        <Btn
                          tone="plain"
                          busy={busy}
                          onClick={() => run(() => api('DELETE', '/automations/' + x.id), 'Automation removed.')}
                        >
                          Remove<span className="sr"> {x.name}</span>
                        </Btn>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : (
              <Empty>No automations yet. A good first one reads your sources every morning.</Empty>
            )
          }
        </Load>
        <form
          className="panel stack"
          onSubmit={e => {
            e.preventDefault();
            void run(
              () =>
                api('POST', '/automations', {
                  brandId: brand.id,
                  kind,
                  schedule: type === 'daily' ? { type, time, days } : { type, minutes: +min },
                }),
              'Automation added.',
            );
          }}
        >
          <h2>Add an automation</h2>
          <Pick label="Job" value={kind} onChange={setKind} options={KINDS} />
          <Pick
            label="When"
            value={type}
            onChange={setType}
            options={[
              ['daily', 'At a fixed time'],
              ['every', 'Again and again'],
            ]}
          />
          {type === 'daily' ? (
            <>
              <Field label="Time" hint={zoneName() + '.'}>
                {f => <input type="time" className="in" required {...f} value={time} onChange={e => setTime(e.target.value)} />}
              </Field>
              <fieldset>
                <legend>Days</legend>
                <div className="row">
                  {DAYS.map((d, i) => (
                    <Check
                      key={d}
                      checked={days.includes(i + 1)}
                      onChange={v => setDays(o => (v ? [...o, i + 1].sort() : o.filter(x => x !== i + 1)))}
                    >
                      {d}
                    </Check>
                  ))}
                </div>
                <small className="hint">Choose none for every day.</small>
              </fieldset>
            </>
          ) : (
            <Pick
              label="How often"
              value={min}
              onChange={setMin}
              options={[
                ['15', 'Every 15 minutes'],
                ['60', 'Every hour'],
                ['360', 'Every 6 hours'],
              ]}
            />
          )}
          <div>
            <Btn type="submit" tone="main" busy={busy}>
              Add
            </Btn>
          </div>
        </form>
      </div>
    </div>
  );
}
