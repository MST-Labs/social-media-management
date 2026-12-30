import { CheckCircle2, Clock, XCircle } from 'lucide-react';
import { useState } from 'react';
import { api, moment, useAction, useApi, zoneName } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Run, SettingsData } from '../types.ts';
import { Btn, Empty, Field, Head, Load, Note, Text } from '../ui.tsx';

const RS: Record<string, [string, string]> = {
  running: ['Working', 'info'],
  waiting_ai: ['Waits for an AI assistant', 'warn'],
  waiting_approval: ['Waits for your approval', 'warn'],
  needs_you: ['Needs you', 'warn'],
  measuring: ['Waits for results', 'info'],
  finished: ['Finished', 'ok'],
  failed: ['Failed', 'bad'],
  cancelled: ['Stopped', ''],
};
export default function Team({ brand }: { brand: Brand }) {
  const team = useApi<{ id: string; name: string; job: string; tools: string[] }[]>('/team'),
    runs = useApi<Run[]>('/team/runs?brandId=' + brand.id, 8000),
    s = useApi<SettingsData>('/settings'),
    [topic, setTopic] = useState(''),
    [at, setAt] = useState(''),
    { run, busy } = useAction();
  return (
    <div className="stack">
      <Head
        title="AI team"
        about="Eight helpers prepare a post step by step. They always stop and wait for your approval before anything is published."
      />
      {s.data?.aiEngine === 'template' && (
        <Note
          kind="warn"
          action={
            <a className="btn" href="#/settings">
              Settings
            </a>
          }
        >
          No AI is chosen, so the team only makes an outline for you to fill in.
        </Note>
      )}
      {s.data?.aiEngine === 'assistant' && (
        <Note
          action={
            <a className="btn" href="#/connect">
              Connect
            </a>
          }
        >
          The writing is done by your own AI assistant, such as Claude. Tell it: "Do the waiting tasks in Social Media Management." It costs
          nothing extra beyond the plan you already have, but it works only when you ask.
        </Note>
      )}
      <div className="two">
        <div className="stack">
          <form
            className="panel stack"
            onSubmit={e => {
              e.preventDefault();
              void run(async () => {
                const r = await api<Run>('POST', '/team/runs', {
                  brandId: brand.id,
                  ...(topic.trim() ? { topic: topic.trim() } : {}),
                  ...(at ? { plannedAt: at } : {}),
                });
                if (r.status === 'failed') throw new Error(r.message);
              }, 'The AI team started.').then(ok => ok && setTopic(''));
            }}
          >
            <h2>Ask for a post</h2>
            <Text label="Topic" value={topic} onChange={setTopic} hint="Leave empty to use the strongest topic from your sources." />
            <Field label="Suggested time (optional)" hint={zoneName() + '. You decide when you approve.'}>
              {f => <input className="in" type="datetime-local" {...f} value={at} onChange={e => setAt(e.target.value)} />}
            </Field>
            <div>
              <Btn type="submit" tone="main" busy={busy}>
                Start the team
              </Btn>
            </div>
          </form>
          <Load from={runs}>
            {l =>
              l.length ? (
                l.map((r, i) => <Card key={r.id} r={r} open={i === 0} />)
              ) : (
                <Empty>The team has not worked for this brand yet.</Empty>
              )
            }
          </Load>
        </div>
        <section className="panel">
          <h2>Who does what</h2>
          <Load from={team}>
            {l => (
              <ul className="list">
                {l.map(t => (
                  <li key={t.id}>
                    <b>{t.name}</b>
                    <br />
                    {t.job}
                    <br />
                    <span className="soft small">May: {t.tools.join(', ')}</span>
                  </li>
                ))}
              </ul>
            )}
          </Load>
        </section>
      </div>
    </div>
  );
}
const show = (v: unknown): string =>
  v == null
    ? ''
    : typeof v !== 'object'
      ? String(v)
      : Array.isArray(v)
        ? v.map(show).join(', ')
        : Object.entries(v)
            .map(([k, x]) => `${k}: ${show(x)}`)
            .join('\n');
function Card({ r, open }: { r: Run; open: boolean }) {
  const { run, busy } = useAction(),
    [t, c] = RS[r.status] ?? [r.status, ''],
    ended = ['finished', 'failed', 'cancelled'].includes(r.status);
  return (
    <article className="panel stack tight">
      <header className="row between">
        <h2>{r.config.topic || 'Topic from your sources'}</h2>
        <span className={'tag ' + c}>{t}</span>
      </header>
      <p>{r.message}</p>
      <p className="soft small">
        Started {moment(r.createdAt)} by {r.startedBy.replace(/^\w+:/, '')}
      </p>
      <div className="row">
        {r.postId && (
          <a className="btn main-btn" href={'#/post/' + r.postId}>
            Open the post
          </a>
        )}
        {!ended && (
          <Btn busy={busy} onClick={() => run(() => api('POST', `/team/runs/${r.id}/cancel`), 'Run stopped.')}>
            Stop this run
          </Btn>
        )}
      </div>
      <details open={open}>
        <summary>Every step</summary>
        <ol className="steps">
          {r.steps.map(s => (
            <li key={s.id}>
              {s.status === 'done' ? (
                <CheckCircle2 size={18} color="var(--green)" aria-hidden />
              ) : s.status === 'failed' ? (
                <XCircle size={18} color="var(--red-text)" aria-hidden />
              ) : (
                <Clock size={18} color="var(--yellow)" aria-hidden />
              )}
              <b>{s.name}</b>{' '}
              <span className="soft small">
                {s.status}, {moment(s.finishedAt ?? s.startedAt)}
                {s.engine ? `, ${s.engine}` : ''}
              </span>
              {s.error && <p style={{ color: 'var(--red-text)' }}>{s.error}</p>}
              {s.output != null && (
                <details>
                  <summary className="small">Result</summary>
                  <pre>{show(s.output)}</pre>
                </details>
              )}
            </li>
          ))}
        </ol>
      </details>
    </article>
  );
}
