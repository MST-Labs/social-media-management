import { useState } from 'react';
import type { importPosts } from '../../../server/plan.ts';
import { api, go, setDirty, useAction, useApi, useDirty, when } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Account } from '../types.ts';
import { Area, Btn, Check, Field, Head, Load, Note, Simulated } from '../ui.tsx';

type Result = ReturnType<typeof importPosts>;
const EXAMPLE =
  'date;time;title;text;hashtags;link;accounts\r\n;;First example;"Write your text here; quotation marks keep it together.";tips security;https://example.com;\r\n;;Second example;Another text;;;\r\n';
/** Excel in Europe often saves CSV in an older letter set. */
async function read(f: File) {
  const b = await f.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}
export default function ImportPage({ brand }: { brand: Brand }) {
  const acc = useApi<Account[]>('/accounts?brandId=' + brand.id),
    [csv, setCsv] = useState(''),
    [ids, setIds] = useState<string[]>([]),
    [fill, setFill] = useState(false),
    [submit, setSubmit] = useState(true),
    [r, setR] = useState<Result | null>(null),
    { run, busy } = useAction(),
    body = { brandId: brand.id, csv, accountIds: ids, fillTimes: fill, submit };
  useDirty(!!csv.trim());
  const change = (f: () => void) => {
      f();
      setR(null);
    },
    wrong = r?.rows.filter(x => x.problems.length).length ?? 0;
  const save = () =>
    run(async () => {
      const x = await api<Result>('POST', '/posts/import', { ...body, save: true });
      setDirty(false);
      go('posts?show=' + (x.waiting ? 'in_review' : 'draft'));
      if (submit && x.waiting < x.created)
        throw new Error(
          `${x.created} posts were added. ${x.created - x.waiting} of them stay in Drafts, because something must be fixed first.`,
        );
    }, 'The posts were added.');
  const sample = () => {
    const u = URL.createObjectURL(new Blob(['\ufeff' + EXAMPLE], { type: 'text/csv' }));
    Object.assign(document.createElement('a'), { href: u, download: 'social-media-management-example.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
  };
  return (
    <div className="stack">
      <Head
        title="Add many posts"
        about="Write your posts in Excel or Google Sheets and add them all at once. You still approve every post."
      >
        <Btn onClick={sample}>Download an example</Btn>
      </Head>
      <div className="two">
        <section className="panel stack">
          <h2>1. Choose the file</h2>
          <Field label="CSV file" hint="In Excel: File, Save as, and choose CSV UTF-8. At most 300 posts.">
            {f => (
              <input
                className="in"
                type="file"
                accept=".csv,.txt,text/csv"
                {...f}
                onChange={e => {
                  const x = e.target.files?.[0];
                  if (x)
                    void run(async () => {
                      if (x.size > 800_000) throw new Error('This file is too large. Use at most 800 KB.');
                      const t = await read(x);
                      change(() => setCsv(t));
                    });
                }}
              />
            )}
          </Field>
          <Area
            label="Or paste the lines here"
            rows={7}
            spellCheck={false}
            value={csv}
            onChange={v => change(() => setCsv(v))}
            placeholder={'date;time;title;text\n2027-01-05;09:00;My title;My text'}
          />
        </section>
        <section className="panel stack">
          <h2>2. Choose where and when</h2>
          <Load from={acc}>
            {l =>
              l.length ? (
                <fieldset>
                  <legend>Accounts for lines without an account</legend>
                  {l.map(a => (
                    <Check
                      key={a.id}
                      checked={ids.includes(a.id)}
                      onChange={v => change(() => setIds(o => (v ? [...o, a.id] : o.filter(x => x !== a.id))))}
                    >
                      <b>{a.label}</b> {a.handle} {a.mode === 'simulated' && <Simulated />}
                    </Check>
                  ))}
                </fieldset>
              ) : (
                <Note
                  action={
                    <a className="btn" href="#/accounts">
                      Add an account
                    </a>
                  }
                >
                  You have no accounts yet.
                </Note>
              )
            }
          </Load>
          <Check
            checked={fill}
            disabled={!brand.slots.length}
            onChange={v => change(() => setFill(v))}
            hint={
              brand.slots.length
                ? 'Each post gets the next free one of your posting times.'
                : 'First set your posting times on the Calendar page.'
            }
          >
            Plan lines without a date for me
          </Check>
          <Check checked={submit} onChange={v => change(() => setSubmit(v))} hint="Otherwise they stay in Drafts.">
            Put them in "Waiting for approval"
          </Check>
        </section>
      </div>
      <section className="panel stack">
        <h2>3. Check, then add</h2>
        <div className="row">
          <Btn
            tone={r ? undefined : 'main'}
            busy={busy}
            disabled={!csv.trim()}
            onClick={() => run(async () => setR(await api<Result>('POST', '/posts/import', body)))}
          >
            Check the lines
          </Btn>
          {r && (
            <Btn tone="main" busy={busy} disabled={!!wrong} onClick={save}>
              Add {r.rows.length} {r.rows.length === 1 ? 'post' : 'posts'}
            </Btn>
          )}
        </div>
        <div role="status">
          {r &&
            (wrong ? (
              <Note kind="bad">
                {wrong} {wrong === 1 ? 'line needs' : 'lines need'} a correction. Nothing has been added yet.
              </Note>
            ) : (
              <Note kind="ok">All lines are correct. Nothing has been added yet.</Note>
            ))}
        </div>
        {r && (
          <ul className="list">
            {[...r.rows]
              .sort((a, b) => +!a.problems.length - +!b.problems.length)
              .map(x => (
                <li key={x.row} className="stack tight">
                  <div className="row between">
                    <span className="grow">
                      <b>Line {x.row}</b> {x.title || x.text.slice(0, 80) || 'No text'}
                    </span>
                    <span>{x.plannedAt ? when(x.plannedAt) : fill ? 'Next free time' : 'No date'}</span>
                  </div>
                  <span className="soft small">{x.accounts.join(', ') || 'No account chosen'}</span>
                  {x.problems.length > 0 && <Note kind="bad">{x.problems.join(' ')}</Note>}
                </li>
              ))}
          </ul>
        )}
      </section>
    </div>
  );
}
