import { useState } from 'react';
import type { Opportunity } from '../../../server/research.ts';
import { api, go, moment, useAction, useApi } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Idea, Item, Run, Source } from '../types.ts';
import { Btn, Dialog, Empty, Head, Load, Note, Pick, Text } from '../ui.tsx';

const Out = ({ url, children }: { url: string; children: string }) =>
  /^https?:/.test(url) ? (
    <a href={url} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
export default function Ideas({ brand }: { brand: Brand }) {
  const b = '?brandId=' + brand.id,
    topics = useApi<Opportunity[]>('/research/topics' + b),
    ideas = useApi<Idea[]>('/ideas' + b),
    items = useApi<Item[]>('/research/items' + b + '&limit=30'),
    sources = useApi<Source[]>('/sources' + b),
    { run, busy } = useAction(),
    [idea, setIdea] = useState(''),
    [add, setAdd] = useState(false);
  const team = (topic: string) =>
    run(async () => {
      const r = await api<Run>('POST', '/team/runs', { brandId: brand.id, topic });
      go('team');
      if (r.status === 'failed') throw new Error(r.message);
    }, 'The AI team started.');
  return (
    <div className="stack">
      <Head
        title="Ideas and trends"
        about="Reads the public sources you choose and shows what they write about. Use it for inspiration, never to copy."
      >
        <Btn onClick={() => setAdd(true)}>Add a source</Btn>
        <Btn
          tone="main"
          busy={busy}
          disabled={!sources.data?.length}
          onClick={() =>
            run(async () => {
              const r = await api<{ added: number; failed: string[] }>('POST', '/sources/refresh', { brandId: brand.id });
              if (r.failed.length) throw new Error(`${r.added} new articles. Problems: ${r.failed.join(' ')}`);
            }, 'Sources are up to date.')
          }
        >
          Read sources now
        </Btn>
      </Head>
      <div className="two">
        <div className="stack">
          <section className="panel">
            <h2>Topics in your sources</h2>
            <Load from={topics}>
              {t =>
                t.length ? (
                  <ul className="list">
                    {t.map(o => (
                      <li key={o.topic} className="stack tight">
                        <h3>{o.topic}</h3>
                        <p>
                          <span className="tag ok">Seen</span> {o.observation}
                        </p>
                        <p>
                          <span className="tag warn">Our guess</span> {o.assumption}
                        </p>
                        <details>
                          <summary className="small">Sources and dates</summary>
                          <ul className="list">
                            {o.sources.map((s, i) => (
                              <li key={i}>
                                <Out url={s.url}>{s.title}</Out>
                                <br />
                                <span className="soft small">
                                  {s.source}, {s.publishedAt ? moment(s.publishedAt) : 'no date given'}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </details>
                        <div className="row">
                          <Btn
                            busy={busy}
                            onClick={() =>
                              run(
                                () =>
                                  api('POST', '/ideas', {
                                    brandId: brand.id,
                                    title: o.topic,
                                    observation: o.observation,
                                    assumption: o.assumption,
                                    evidence: o.sources.slice(0, 10).map(s => ({ title: s.title, url: s.url })),
                                  }),
                                'Idea saved.',
                              )
                            }
                          >
                            Save as idea
                          </Btn>
                          <Btn busy={busy} onClick={() => team(o.topic)}>
                            Let the AI team write it
                          </Btn>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="soft">
                    {sources.data?.length ? 'No topic is mentioned often enough this week.' : 'Add at least one source to see topics.'}
                  </p>
                )
              }
            </Load>
          </section>
          <section className="panel">
            <h2>Latest articles</h2>
            <Load from={items}>
              {l =>
                l.length ? (
                  <ul className="list">
                    {l.map(i => (
                      <li key={i.id}>
                        <Out url={i.url}>{i.title}</Out>
                        <br />
                        <span className="soft small">
                          {i.source}, {i.publishedAt ? moment(i.publishedAt) : 'no date given'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="soft">No articles yet.</p>
                )
              }
            </Load>
          </section>
        </div>
        <div className="stack">
          <section className="panel stack tight">
            <h2>Your ideas</h2>
            <form
              className="row"
              style={{ alignItems: 'end' }}
              onSubmit={e => {
                e.preventDefault();
                if (idea.trim())
                  void run(() => api('POST', '/ideas', { brandId: brand.id, title: idea.trim() }), 'Idea saved.').then(
                    ok => ok && setIdea(''),
                  );
              }}
            >
              <div className="grow">
                <Text label="New idea" value={idea} onChange={setIdea} />
              </div>
              <Btn type="submit" busy={busy}>
                Save
              </Btn>
            </form>
            <Load from={ideas}>
              {l =>
                l.length ? (
                  <ul className="list">
                    {l.map(i => (
                      <li key={i.id} className="stack tight">
                        <b>{i.title}</b>
                        {i.angle && <span>{i.angle}</span>}
                        <div className="row">
                          <a className="btn" href={'#/create?title=' + encodeURIComponent(i.title)}>
                            Write it
                          </a>
                          <Btn busy={busy} onClick={() => team(i.title)}>
                            AI team
                          </Btn>
                          <Btn tone="plain" busy={busy} onClick={() => run(() => api('DELETE', '/ideas/' + i.id), 'Idea put away.')}>
                            Remove<span className="sr"> {i.title}</span>
                          </Btn>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="soft">No ideas saved.</p>
                )
              }
            </Load>
          </section>
          <section className="panel">
            <h2>Sources</h2>
            <Load from={sources}>
              {l =>
                l.length ? (
                  <ul className="list">
                    {l.map(s => (
                      <li key={s.id} className="row between">
                        <div className="grow">
                          <b>{s.name}</b>
                          <br />
                          <span className="soft small">
                            {s.items} items, last read {moment(s.lastFetchedAt)}
                          </span>
                          {s.lastError && <Note kind="warn">{s.lastError}</Note>}
                        </div>
                        <Btn tone="plain" busy={busy} onClick={() => run(() => api('DELETE', '/sources/' + s.id), 'Source removed.')}>
                          Remove<span className="sr"> {s.name}</span>
                        </Btn>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty action={<Btn onClick={() => setAdd(true)}>Add a source</Btn>}>
                    A source is a website feed (RSS) or the popular topics of a Mastodon server.
                  </Empty>
                )
              }
            </Load>
          </section>
        </div>
      </div>
      {add && <AddSource brand={brand} onClose={() => setAdd(false)} />}
    </div>
  );
}
function AddSource({ brand, onClose }: { brand: Brand; onClose: () => void }) {
  const [kind, setKind] = useState<'feed' | 'mastodon_trends'>('feed'),
    [url, setUrl] = useState(''),
    { run, busy } = useAction();
  return (
    <Dialog title="Add a source" onClose={onClose}>
      <Pick
        label="Kind"
        value={kind}
        onChange={setKind}
        options={[
          ['feed', 'Website feed (RSS or Atom)'],
          ['mastodon_trends', 'Popular topics on a Mastodon server'],
        ]}
      />
      <Text
        label="Address"
        type="url"
        value={url}
        onChange={setUrl}
        placeholder={kind === 'feed' ? 'https://example.com/feed' : 'https://mastodon.social'}
        hint={
          kind === 'feed'
            ? 'Many news sites have a page called RSS with these addresses. Read their terms: a feed lets you read headlines, not copy articles.'
            : 'Uses the public trends list of that server.'
        }
      />
      <div className="row">
        <Btn
          tone="main"
          busy={busy}
          disabled={!url}
          onClick={() =>
            run(() => api('POST', '/sources', { brandId: brand.id, kind, url: url.trim() }), 'Source added.').then(ok => ok && onClose())
          }
        >
          Check and add
        </Btn>
        <Btn tone="plain" onClick={onClose}>
          Cancel
        </Btn>
      </div>
    </Dialog>
  );
}
