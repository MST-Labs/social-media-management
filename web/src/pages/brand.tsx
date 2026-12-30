import { useState } from 'react';
import { api, useAction, useApi, useDirty } from '../api.ts';
import type { Brand } from '../app.tsx';
import { Area, Btn, Dialog, Field, Head, Load, list, Sure, Text } from '../ui.tsx';

export default function BrandPage({ brand }: { brand: Brand }) {
  const [f, setF] = useState({
      name: brand.name as string,
      about: brand.about as string,
      audience: brand.audience as string,
      voice: brand.voice as string,
      pillars: brand.pillars.join('\n'),
      bannedWords: brand.bannedWords.join(', '),
      hashtags: brand.hashtags.join(', '),
    }),
    [colors, setColors] = useState({ bg: '#000000', text: '#FFFFFF', accent: '#A9BCFF', ...brand.colors }),
    { run, busy } = useAction(),
    [add, setAdd] = useState<'' | 'brand' | 'campaign'>(''),
    [n, setN] = useState(''),
    set = (k: keyof typeof f) => (v: string) => setF(o => ({ ...o, [k]: v }));
  const now = JSON.stringify([f, colors]),
    [saved, setSaved] = useState(now);
  useDirty(now !== saved);
  const b = '?brandId=' + brand.id,
    camps = useApi<{ id: string; name: string; goal: string }[]>('/campaigns' + b),
    temps = useApi<{ id: string; name: string; body: string }[]>('/templates' + b);
  return (
    <div className="stack">
      <Head title="Brand" about="The AI team follows this description, so clear answers give better posts.">
        <Btn
          onClick={() => {
            setN('');
            setAdd('brand');
          }}
        >
          Add another brand
        </Btn>
        <Btn
          tone="main"
          busy={busy}
          onClick={() =>
            run(
              () =>
                api('PATCH', '/brands/' + brand.id, {
                  ...f,
                  pillars: list(f.pillars),
                  bannedWords: list(f.bannedWords),
                  hashtags: list(f.hashtags),
                  colors,
                }),
              'Brand saved.',
            ).then(ok => {
              if (ok) setSaved(now);
            })
          }
        >
          Save
        </Btn>
      </Head>
      <div className="two">
        <section className="panel stack">
          <Text label="Name" value={f.name} onChange={set('name')} />
          <Area label="What does it do?" value={f.about} onChange={set('about')} />
          <Area
            label="Who are the posts for?"
            value={f.audience}
            onChange={set('audience')}
            placeholder="Owners of small shops who do their own marketing"
          />
          <Area label="How should it sound?" value={f.voice} onChange={set('voice')} placeholder="Friendly, short sentences, no jargon" />
          <Area
            label="Main topics"
            value={f.pillars}
            onChange={set('pillars')}
            hint="One per line. Ideas and trends looks for these words first."
          />
        </section>
        <div className="stack">
          <section className="panel stack">
            <Text
              label="Words to avoid"
              value={f.bannedWords}
              onChange={set('bannedWords')}
              hint="Separate with commas. A post with one of these words cannot be approved."
            />
            <Text label="Usual hashtags" value={f.hashtags} onChange={set('hashtags')} />
            <fieldset>
              <legend>Colours for graphics</legend>
              <div className="row">
                {(
                  [
                    ['bg', 'Background'],
                    ['text', 'Text'],
                    ['accent', 'Accent'],
                  ] as const
                ).map(([k, t]) => (
                  <Field key={k} label={t}>
                    {p => (
                      <input
                        type="color"
                        className="in"
                        style={{ width: 90, padding: 4 }}
                        {...p}
                        value={colors[k]}
                        onChange={e => setColors(o => ({ ...o, [k]: e.target.value }))}
                      />
                    )}
                  </Field>
                ))}
              </div>
            </fieldset>
          </section>
          <section className="panel">
            <header>
              <h2>Campaigns</h2>
              <Btn
                onClick={() => {
                  setN('');
                  setAdd('campaign');
                }}
              >
                Add
              </Btn>
            </header>
            <p className="soft">A campaign groups posts so you can compare results.</p>
            <Load from={camps}>
              {l => (
                <ul className="list">
                  {l.map(c => (
                    <li key={c.id} className="row between">
                      <span className="grow">{c.name}</span>
                      <Sure
                        busy={busy}
                        yes={<>Yes, remove {c.name}</>}
                        onYes={() => void run(() => api('DELETE', '/campaigns/' + c.id), 'Campaign removed. Its posts are still there.')}
                      >
                        Remove<span className="sr"> {c.name}</span>
                      </Sure>
                    </li>
                  ))}
                </ul>
              )}
            </Load>
          </section>
          <section className="panel">
            <h2>Saved texts</h2>
            <Load from={temps}>
              {l =>
                l.length ? (
                  <ul className="list">
                    {l.map(t => (
                      <li key={t.id} className="row between">
                        <span className="grow clip">{t.name}</span>
                        <Btn tone="plain" busy={busy} onClick={() => run(() => api('DELETE', '/templates/' + t.id), 'Saved text removed.')}>
                          Remove<span className="sr"> {t.name}</span>
                        </Btn>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="soft">Save a text for reuse on the Create page.</p>
                )
              }
            </Load>
          </section>
        </div>
      </div>
      <section className="panel stack tight">
        <h2>Put this brand away</h2>
        <p className="soft">
          It leaves the menu, its accounts are disconnected and its AI keys stop working. Its texts, files and history stay stored on this
          computer.
        </p>
        <div className="row">
          <Sure
            busy={busy}
            yes={<>Yes, put {brand.name} away</>}
            onYes={() => void run(() => api('DELETE', '/brands/' + brand.id), 'Brand put away.')}
          >
            Put away
          </Sure>
        </div>
      </section>
      {add && (
        <Dialog title={add === 'brand' ? 'Add a brand' : 'Add a campaign'} onClose={() => setAdd('')}>
          <form
            className="stack"
            onSubmit={e => {
              e.preventDefault();
              void run(
                () => (add === 'brand' ? api('POST', '/brands', { name: n }) : api('POST', '/campaigns', { brandId: brand.id, name: n })),
                add === 'brand' ? 'Brand added. Choose it in the menu.' : 'Campaign added.',
              ).then(ok => ok && setAdd(''));
            }}
          >
            <Text label="Name" data-first required value={n} onChange={setN} />
            {add === 'brand' && <p className="soft">Each brand has its own accounts, files, posts and results.</p>}
            <div>
              <Btn type="submit" tone="main" busy={busy}>
                Add
              </Btn>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
