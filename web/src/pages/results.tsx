import { useState } from 'react';
import { api, moment, useAction, useApi, when, zoneName } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Analytics, Lesson } from '../types.ts';
import { Btn, Dialog, Empty, Head, Load, Note, net, Pick, Text } from '../ui.tsx';

const K = ['views', 'likes', 'comments', 'shares', 'quotes'] as const;
const Bars = ({ title, rows }: { title: string; rows: Analytics['byFormat'] }) => {
  const max = Math.max(...rows.map(r => r.average), 1);
  return (
    <section className="panel">
      <h2>{title}</h2>
      <p className="soft small">Average reactions per post: likes, comments, shares and quotes together.</p>
      {rows.length ? (
        <div role="list">
          {rows.map(r => (
            <div key={r.name} className="bar" role="listitem" title={`${r.name}: ${r.average} on average over ${r.posts} posts`}>
              <span className="clip">{r.name}</span>
              <span className="fill">
                <i style={{ width: `${(r.average / max) * 65}%` }} />
                <b>{r.average}</b>
                <span className="soft small">
                  {r.posts} {r.posts === 1 ? 'post' : 'posts'}
                </span>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="soft">No measured posts yet.</p>
      )}
    </section>
  );
};
function Line({ a }: { a: Analytics['accounts'][number] }) {
  const h = a.history as { at: string; value: number }[];
  if (h.length < 2) return null;
  const v = h.map(x => x.value),
    lo = Math.min(...v),
    hi = Math.max(...v),
    t0 = Date.parse(h[0]!.at),
    t1 = Date.parse(h.at(-1)!.at) || 1,
    x = (s: string) => 4 + ((Date.parse(s) - t0) / Math.max(1, t1 - t0)) * 292,
    y = (n: number) => (hi === lo ? 30 : 54 - ((n - lo) / (hi - lo)) * 48);
  return (
    <>
      <svg
        viewBox="0 0 300 60"
        width="100%"
        height="60"
        preserveAspectRatio="none"
        role="img"
        aria-label={`Followers from ${h[0]!.value} to ${h.at(-1)!.value}`}
      >
        <polyline
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          points={h.map(p => `${x(p.at)},${y(p.value)}`).join(' ')}
        />
      </svg>
      <details>
        <summary className="small">All measurements</summary>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th className="n">Followers</th>
            </tr>
          </thead>
          <tbody>
            {[...h]
              .reverse()
              .slice(0, 60)
              .map(p => (
                <tr key={p.at}>
                  <td>{moment(p.at)}</td>
                  <td className="n">{p.value}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </>
  );
}
const cell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t]/.test(s) && Number.isNaN(+s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};
function download(a: Analytics) {
  const rows = [
    [`Published (${zoneName()})`, 'Network', 'Account', 'Title', 'Format', 'Campaign', ...K, 'Source', 'Measured (UTC)', 'Address'],
    ...a.posts.map(p => [
      p.publishedLocal,
      net(p.network).label,
      p.handle,
      p.title,
      p.format,
      p.campaign,
      ...K.map(k => p.metrics?.[k]),
      p.source,
      p.measuredAt,
      p.url,
    ]),
  ];
  const u = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), { href: u, download: `social-media-management-results-${a.days}-days.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(u), 5000);
}
export default function Results({ brand }: { brand: Brand }) {
  const [days, setDays] = useState<'7' | '30' | '90' | '365'>('30'),
    a = useApi<Analytics>(`/analytics?brandId=${brand.id}&days=${days}`, 60_000),
    lessons = useApi<Lesson[]>('/lessons?brandId=' + brand.id),
    [type, setType] = useState<{ targetId?: string; accountId?: string; name: string } | null>(null);
  return (
    <div className="stack">
      <Head title="Results" about="Only numbers that a network really reported, or that you typed in. Practice posts never count.">
        {a.data && a.data.posts.length > 0 && <Btn onClick={() => download(a.data!)}>Download for Excel (CSV)</Btn>}
      </Head>
      <Pick
        label="Period"
        value={days}
        onChange={setDays}
        options={[
          ['7', 'Last 7 days'],
          ['30', 'Last 30 days'],
          ['90', 'Last 90 days'],
          ['365', 'Last year'],
        ]}
      />
      <Load from={a}>
        {d => (
          <>
            {d.gaps.map(g => (
              <Note key={g} kind="info">
                {g}
              </Note>
            ))}
            {!d.posts.length && !d.accounts.length ? (
              <Empty
                action={
                  <a className="btn" href="#/accounts">
                    Connect an account
                  </a>
                }
              >
                Results appear here after your first real post.
              </Empty>
            ) : (
              <>
                <div className="stats">
                  <div className="stat">
                    <b>{d.totals.published}</b>
                    <span>Real posts</span>
                  </div>
                  {(['views', 'likes', 'comments', 'shares'] as const).map(k => (
                    <div key={k} className="stat">
                      <b>{d.totals[k]?.value ?? 'Not known'}</b>
                      <span>
                        {k[0]!.toUpperCase() + k.slice(1)}
                        {d.totals[k] ? `, from ${d.totals[k]!.posts} posts` : ''}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="two even">
                  <Bars title="By network" rows={d.byNetwork} />
                  <Bars title="By format" rows={d.byFormat} />
                  <Bars title="By hour of the day" rows={d.byHour} />
                  <Bars title="By campaign" rows={d.byCampaign} />
                </div>
                <section className="panel">
                  <h2>Followers</h2>
                  <div className="two even">
                    {d.accounts.map(x => (
                      <div key={x.accountId}>
                        <h3>
                          {net(x.network).label} {x.handle}
                        </h3>
                        <p className="num">
                          <b>{x.followers ?? 'Not known yet'}</b>
                          {x.change !== null && ` (${x.change > 0 ? '+' : ''}${x.change} in this period)`}
                        </p>
                        <p className="soft small">{x.source ? `${x.source}, ${moment(x.measuredAt)}` : 'No measurement yet.'}</p>
                        <Line a={x} />
                        <Btn tone="plain" onClick={() => setType({ accountId: x.accountId, name: `${net(x.network).label} ${x.handle}` })}>
                          Type in a number
                          <span className="sr">
                            {' '}
                            for {net(x.network).label} {x.handle}
                          </span>
                        </Btn>
                      </div>
                    ))}
                  </div>
                </section>
                <section className="panel">
                  <h2>Posts</h2>
                  {d.posts.length ? (
                    <div className="scroll" tabIndex={0} role="region" aria-label="Table of posts">
                      <table>
                        <thead>
                          <tr>
                            <th>Post</th>
                            <th>Published</th>
                            {K.map(k => (
                              <th key={k} className="n">
                                {k[0]!.toUpperCase() + k.slice(1)}
                              </th>
                            ))}
                            <th>Source</th>
                            <th>
                              <span className="sr">Action</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {d.posts.map(p => (
                            <tr key={p.targetId}>
                              <td>
                                <a href={'#/post/' + p.postId}>{p.title}</a>
                                <br />
                                <span className="soft small">{net(p.network).label}</span>
                              </td>
                              <td>{when(p.publishedLocal)}</td>
                              {K.map(k => (
                                <td key={k} className="n">
                                  {p.metrics?.[k] ?? <span className="soft">not known</span>}
                                </td>
                              ))}
                              <td className="small">
                                {p.source ? (
                                  <>
                                    {p.source}
                                    <br />
                                    <span className="soft">{moment(p.measuredAt)}</span>
                                  </>
                                ) : (
                                  'None yet'
                                )}
                              </td>
                              <td>
                                <Btn tone="plain" onClick={() => setType({ targetId: p.targetId, name: p.title })}>
                                  Type in<span className="sr"> numbers for {p.title || 'this post'}</span>
                                </Btn>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="soft">No real posts in this period.</p>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </Load>
      <section className="panel">
        <h2>Lessons</h2>
        <Load from={lessons}>
          {l =>
            l.length ? (
              <ul className="list">
                {l.map(x => (
                  <li key={x.id}>{x.text}</li>
                ))}
              </ul>
            ) : (
              <p className="soft">
                No lessons yet. The app needs at least 5 measured posts on each side of a comparison, so it does not draw conclusions from
                luck.
              </p>
            )
          }
        </Load>
      </section>
      {type && <TypeIn {...type} onClose={() => setType(null)} />}
    </div>
  );
}
function TypeIn({ targetId, accountId, name, onClose }: { targetId?: string; accountId?: string; name: string; onClose: () => void }) {
  const keys = accountId && !targetId ? ['followers'] : [...K],
    [v, setV] = useState<Record<string, string>>({}),
    { run, busy } = useAction(),
    values = Object.entries(v)
      .filter(([, x]) => x !== '')
      .map(([k, x]) => ({ name: k, value: +x }));
  return (
    <Dialog title="Type in real numbers" onClose={onClose}>
      <p>{name}. Copy the numbers you see on the network itself. They are marked "Typed in by you".</p>
      <div className="two even">
        {keys.map(k => (
          <Text
            key={k}
            label={k[0]!.toUpperCase() + k.slice(1)}
            type="number"
            min={0}
            step={1}
            value={v[k] ?? ''}
            onChange={x => setV(o => ({ ...o, [k]: x }))}
          />
        ))}
      </div>
      <div>
        <Btn
          tone="main"
          busy={busy}
          disabled={!values.length}
          onClick={() => run(() => api('POST', '/metrics', { targetId, accountId, values }), 'Numbers saved.').then(ok => ok && onClose())}
        >
          Save
        </Btn>
      </div>
    </Dialog>
  );
}
