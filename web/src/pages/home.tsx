import { addDays, api, go, longDay, moment, useAction, useApi, when, zoneName } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Overview, Post } from '../types.ts';
import { allSim, Btn, Empty, Head, Load, Note, name, nets, Simulated, Status, statusOf, Thumb, tone } from '../ui.tsx';

export function HomePage({ brand, o }: { brand: Brand; o: { data?: Overview; error?: string; reload: () => void } }) {
  return <Load from={o}>{d => <Home brand={brand} d={d} />}</Load>;
}
export const PostRow = ({ p, date }: { p: Post; date?: string }) => (
  <li className="post-row">
    <Thumb m={p.media[0]} />
    <div className="grow">
      <a className="clip" style={{ display: 'block', fontWeight: 600 }} href={'#/post/' + p.id}>
        {name(p)}
      </a>
      <span className="soft small">
        {date ?? when(p.scheduledLocal ?? p.plannedLocal)} · {nets(p)}
      </span>
    </div>
    <span className="tags">
      {allSim(p) && <Simulated />}
      <Status s={p.status} sim={allSim(p)} />
    </span>
  </li>
);

function Home({ brand, d }: { brand: Brand; d: Overview }) {
  const { run, busy } = useAction(),
    today = d.now.slice(0, 10),
    day = useApi<Post[]>(`/calendar?brandId=${brand.id}&from=${today}T00:00&to=${addDays(today, 1)}T00:00`, 30_000);
  const real = d.accounts.filter(a => a.mode === 'live'),
    broken = d.accounts.filter(a => a.status !== 'connected' || a.lastError),
    n = d.counts;
  const start = [
    ['Describe your brand', !!brand.voice && !!brand.audience, 'brand'],
    ['Add a practice account, or connect a real one', d.accounts.length > 0, 'accounts'],
    ['Write your first post', n.drafts + n.inReview + n.approved + n.scheduled + n.published > 0, 'create'],
    ['Approve it and pick a time', n.scheduled + n.published > 0, 'posts'],
  ] as const;
  return (
    <div className="stack">
      <Head title="Home" about={`${brand.name} · ${longDay(d.now)}, ${d.now.slice(11)} ${zoneName()}`}>
        <Btn tone="main" onClick={() => go('create')}>
          Write a post
        </Btn>
      </Head>
      {d.paused && (
        <Note
          kind="warn"
          action={
            <Btn busy={busy} onClick={() => run(() => api('PATCH', '/settings', { paused: false }), 'Publishing continues.')}>
              Continue publishing
            </Btn>
          }
        >
          <b>Publishing is paused.</b> Nothing goes out until you continue.
        </Note>
      )}
      {d.alerts.map(a => (
        <Note
          key={a.id}
          kind={a.level === 'error' ? 'bad' : a.level === 'warning' ? 'warn' : 'info'}
          action={
            <Btn tone="plain" onClick={() => run(() => api('POST', `/alerts/${a.id}/dismiss`))}>
              Hide
            </Btn>
          }
        >
          {a.message} <span className="soft small">{moment(a.createdAt)}</span>
        </Note>
      ))}
      <section className="panel">
        <header>
          <h2>Today</h2>
          <a href="#/calendar">Open the calendar</a>
        </header>
        <Load from={day}>{posts => <Rail now={d.now} posts={posts} />}</Load>
      </section>
      <div className="stats">
        <a className="stat" href="#/posts?show=in_review">
          <b>{n.inReview}</b>
          <span>Waiting for your approval</span>
        </a>
        <a className="stat" href="#/posts?show=scheduled">
          <b>{n.scheduled}</b>
          <span>Scheduled</span>
        </a>
        <a className="stat" href="#/posts?show=draft">
          <b>{n.drafts}</b>
          <span>Drafts</span>
        </a>
        <a className="stat" href="#/posts?show=failed">
          <b>{n.failed + n.needsCheck}</b>
          <span>Failed or needs a check</span>
        </a>
        <a className="stat" href="#/inbox">
          <b>{d.newMessages}</b>
          <span>New messages</span>
        </a>
      </div>
      <div className="two">
        <div className="stack">
          {!start.every(s => s[1]) && (
            <section className="panel">
              <h2>Get started</h2>
              <ol className="list">
                {start.map(([t, done, to]) => (
                  <li key={t} className="row between">
                    <span>{done ? <s className="soft">{t}</s> : t}</span>
                    {done ? (
                      <span className="tag ok">Done</span>
                    ) : (
                      <a className="btn" href={'#/' + to}>
                        Open<span className="sr">: {t}</span>
                      </a>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          )}
          <section className="panel">
            <header>
              <h2>Waiting for your approval</h2>
              <a href="#/posts?show=in_review">See all</a>
            </header>
            {d.waiting.length ? (
              <ul className="list">
                {d.waiting.map(p => (
                  <PostRow key={p.id} p={p} />
                ))}
              </ul>
            ) : (
              <p className="soft">Nothing is waiting. Posts from the AI team and from your drafts appear here.</p>
            )}
          </section>
          <section className="panel">
            <header>
              <h2>Next to go out</h2>
            </header>
            {d.next.length ? (
              <ul className="list">
                {d.next.map(p => (
                  <PostRow key={p.id} p={p} />
                ))}
              </ul>
            ) : (
              <p className="soft">Nothing is scheduled.</p>
            )}
          </section>
        </div>
        <div className="stack">
          <section className="panel">
            <header>
              <h2>Accounts</h2>
              <a href="#/accounts">Manage</a>
            </header>
            {d.accounts.length ? (
              <>
                <p>
                  {real.length ? `${real.length} real` : 'No real account yet'}, {d.accounts.length - real.length} practice.
                </p>
                {broken.length ? (
                  <ul className="list">
                    {broken.map(a => (
                      <li key={a.id}>
                        <b>
                          {a.label} {a.handle}
                        </b>{' '}
                        needs attention. <span className="soft">{a.lastError}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  real.length > 0 && <p className="soft">Every real account was fine at its last check.</p>
                )}
                {real.length > 0 && !d.livePublishing && <p className="soft">Real publishing is switched off in Settings.</p>}
              </>
            ) : (
              <Empty
                action={
                  <a className="btn" href="#/accounts">
                    Add an account
                  </a>
                }
              >
                You have no accounts yet. A practice account lets you try everything without publishing.
              </Empty>
            )}
          </section>
          <section className="panel">
            <header>
              <h2>Results, last 30 days</h2>
              <a href="#/results">Details</a>
            </header>
            {d.totals.published ? (
              <p className="num">
                {d.totals.published} real posts.{' '}
                {(['views', 'likes', 'comments', 'shares'] as const)
                  .map(
                    k =>
                      `${k[0]!.toUpperCase() + k.slice(1)}: ${d.totals[k] ? `${d.totals[k]!.value} (from ${d.totals[k]!.posts})` : 'not reported'}`,
                  )
                  .join(', ')}
                .
              </p>
            ) : null}
            {d.followers.map(f => (
              <p key={f.accountId} className="num">
                {f.handle}: {f.followers ?? 'unknown'} followers{f.measuredAt ? `, ${moment(f.measuredAt)}` : ''}
                {f.change ? ` (${f.change > 0 ? '+' : ''}${f.change})` : ''}
              </p>
            ))}
            {d.gaps.map(g => (
              <p key={g} className="soft">
                {g}
              </p>
            ))}
          </section>
          <section className="panel">
            <header>
              <h2>AI team and automations</h2>
              <a href="#/team">Open</a>
            </header>
            <p>
              {d.aiTasksWaiting ? (
                <>
                  <b>
                    {d.aiTasksWaiting} writing {d.aiTasksWaiting === 1 ? 'task waits' : 'tasks wait'}
                  </b>{' '}
                  for your AI assistant. <a href="#/connect">How to connect it</a>
                </>
              ) : (
                'No writing task is waiting.'
              )}
            </p>
            {d.automations
              .filter(a => a.enabled)
              .map(a => (
                <p key={a.id} className="soft">
                  {a.name}: next {moment(a.nextRunAt)}
                  {a.lastStatus === 'failed' ? ', last time failed' : ''}
                </p>
              ))}
          </section>
          <section className="panel">
            <h2>Costs and usage</h2>
            <p>{d.cost}</p>
            <p className="soft num">
              Sent this month: {d.sentThisMonth.real} real, {d.sentThisMonth.simulated} practice.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
const mins = (l: string) => +l.slice(11, 13) * 60 + +l.slice(14, 16);
function Rail({ now, posts }: { now: string; posts: Post[] }) {
  const pct = (m: number) => `${m / 14.4}%`,
    at = mins(now);
  return (
    <>
      <div className="rail">
        <div className="track" />
        <div className="past" style={{ width: pct(at) }} />
        <div className="now" style={{ left: pct(at) }} aria-hidden />
        {[0, 6, 12, 18, 24].map(h => (
          <span key={h} className={'hour' + (h === 24 ? ' last' : '')} style={{ left: pct(h * 60) }} aria-hidden>
            {String(h).padStart(2, '0')}:00
          </span>
        ))}
        {posts.map(p => {
          const l = (p.scheduledLocal ?? p.plannedLocal)!,
            t = tone(p);
          return (
            <button
              key={p.id}
              type="button"
              tabIndex={-1}
              aria-hidden
              className={
                'dot ' + (['ok', 'info'].includes(t) && p.publishedAt ? 'done' : t === 'bad' ? 'wrong' : p.scheduledLocal ? '' : 'wait')
              }
              style={{ left: pct(mins(l)) }}
              title={`${l.slice(11)} ${name(p)}`}
              onClick={() => go('post/' + p.id)}
            />
          );
        })}
      </div>
      {posts.length ? (
        <ul className="row" style={{ listStyle: 'none', padding: 0 }}>
          {posts.map(p => (
            <li key={p.id} style={{ margin: 0 }}>
              <a className="btn plain" href={'#/post/' + p.id}>
                <span className="num">{(p.scheduledLocal ?? p.plannedLocal)!.slice(11)}</span> {name(p)}{' '}
                <span className="soft small">{statusOf(p.status, allSim(p))?.text}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="soft">Nothing is planned for today.</p>
      )}
    </>
  );
}
