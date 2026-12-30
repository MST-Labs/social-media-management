import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { compose } from '../../../server/compose.ts';
import { textLength } from '../../../server/networks/catalog.ts';
import { YT_DEFAULTS } from '../../../server/networks/youtube-options.ts';
import type { Issue } from '../../../server/posts.ts';
import { type ApiError, api, go, setDirty, toast, useAction, useApi, when, zoneName } from '../api.ts';
import type { Brand } from '../app.tsx';
import { changes, type Draft, dateOf, fromPost, tags, toBody } from '../draft.ts';
import { NextFree } from '../slots.tsx';
import type { Account, MediaItem, Post } from '../types.ts';
import {
  Area,
  Btn,
  Check,
  Dialog,
  Field,
  Head,
  Issues,
  Load,
  Note,
  net,
  Pick,
  Preview,
  Seg,
  Simulated,
  Status,
  Text,
  Thumb,
} from '../ui.tsx';
import { YouTubeSettings } from '../youtube.tsx';
import { MediaTile } from './media.tsx';
import { ApproveDialog } from './post.tsx';

const blank = (b: Brand): Draft => ({
  title: '',
  body: '',
  hashtags: b.hashtags.join(', '),
  link: '',
  aiLabel: false,
  aiAssisted: false,
  evergreen: false,
  campaignId: '',
  mediaIds: [],
  targets: {},
  youtube: {},
  plannedAt: '',
  unit: 'none',
  every: 1,
  until: '',
});

/** The first save moves from #/create to #/edit/id, which builds a new editor. This hands over the check result and anything typed during the save. */
let handover: { id: string; issues: Issue[] | null; approve: Post | null; draft: Draft | null } | null = null;

export default function ComposePage({ brand, id }: { brand: Brand; id?: string }) {
  const post = useApi<Post>(id ? '/posts/' + id : null),
    accounts = useApi<Account[]>('/accounts?brandId=' + brand.id),
    media = useApi<MediaItem[]>('/media?brandId=' + brand.id);
  if (id)
    return (
      <Load from={post}>
        {p =>
          p.brandId !== brand.id ? (
            <Note kind="warn">This post belongs to another brand. Choose that brand in the menu, then open the post again.</Note>
          ) : (
            <Load from={accounts}>
              {a => <Load from={media}>{m => <Editor key={p.id} brand={brand} post={p} accounts={a} media={m} />}</Load>}
            </Load>
          )
        }
      </Load>
    );
  return <Load from={accounts}>{a => <Load from={media}>{m => <Editor brand={brand} accounts={a} media={m} />}</Load>}</Load>;
}
/** Stays open while you clear the text. */
function Own({ start, children }: { start: boolean; children: ReactNode }) {
  const [open, set] = useState(start);
  return (
    <details open={open} onToggle={e => set(e.currentTarget.open)}>
      {children}
    </details>
  );
}
function Editor({ brand, post, accounts, media }: { brand: Brand; post?: Post; accounts: Account[]; media: MediaItem[] }) {
  const query = new URLSearchParams(location.hash.split('?')[1] ?? ''),
    campaigns = useApi<{ id: string; name: string }[]>('/campaigns?brandId=' + brand.id),
    templates = useApi<{ id: string; name: string; body: string }[]>('/templates?brandId=' + brand.id);
  const [given] = useState(() => (post && handover?.id === post.id ? handover : null)),
    [d, setD] = useState<Draft>(() =>
      post
        ? (given?.draft ?? fromPost(post))
        : {
            ...blank(brand),
            body: query.get('text') ?? '',
            title: query.get('title') ?? '',
            plannedAt: query.get('at') ?? '',
            mediaIds: query.get('media')?.split(',') ?? [],
            targets: accounts.length === 1 ? { [accounts[0]!.id]: '' } : {},
          },
    );
  const [saved, setSaved] = useState(() => JSON.stringify(post ? fromPost(post, true) : d)),
    [read, setRead] = useState(post?.contentHash),
    latest = useRef(d),
    [picking, setPicking] = useState(false),
    [reuse, setReuse] = useState(''),
    [tab, setTab] = useState(''),
    [issues, setIssues] = useState<Issue[] | null>(given?.issues ?? null),
    [approving, setApproving] = useState<Post | null>(given?.approve ?? null),
    { run, busy } = useAction();
  const dirty = JSON.stringify(d) !== saved,
    set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD(o => ({ ...o, [k]: v }));
  latest.current = d;
  useEffect(() => {
    handover = null;
  }, []);
  useEffect(() => {
    setDirty(dirty);
    return () => setDirty(false);
  }, [dirty]);
  const chosen = accounts.filter(a => a.id in d.targets),
    shown = chosen.find(a => a.id === tab) ?? chosen[0],
    shots = useMemo(() => d.mediaIds.map(i => media.find(m => m.id === i)).filter(m => !!m), [d.mediaIds, media]);
  const base = { body: d.body.trim(), hashtags: tags(d.hashtags), link: d.link.trim(), aiLabel: d.aiLabel },
    limit = (a: Account) => {
      const e = net(a.network),
        max = shots.length && e.captionWithMedia ? e.captionWithMedia : e.maxText;
      return { n: textLength(e, compose(base, d.targets[a.id])), max };
    };
  const save = async (): Promise<Post> => {
    if (post && !dirty) return post;
    if (d.unit !== 'none' && !d.until) throw new Error('Choose the last day of the repeat.');
    const p = post
      ? await api<Post>('PATCH', '/posts/' + post.id, { ...changes(d, JSON.parse(saved)), ifHash: read })
      : await api<Post>('POST', '/posts', { brandId: brand.id, ...toBody(d) });
    const at = dateOf(p);
    setSaved(JSON.stringify({ ...d, plannedAt: post ? at : d.plannedAt }));
    setRead(p.contentHash);
    if (post && at !== d.plannedAt) setD(o => (o.plannedAt === d.plannedAt ? { ...o, plannedAt: at } : o)); // moved somewhere else in the meantime
    return p;
  };
  const after = (p: Post, issues: Issue[] | null = null, approve: Post | null = null) => {
    if (post) {
      if (issues) {
        setIssues(issues);
        setApproving(approve);
      }
      return;
    }
    const typed = latest.current !== d;
    handover = { id: p.id, issues, approve: typed ? null : approve, draft: typed ? latest.current : null };
    setDirty(false);
    go('edit/' + p.id);
  };
  const check = async () => {
    const p = await save();
    if (['approved', 'scheduled'].includes(p.status)) {
      setDirty(false);
      toast('This post is still approved. Nothing in the text or pictures changed.');
      go('post/' + p.id);
      return;
    }
    // The draft is safe from here on, so a failed check may not lead to a second copy.
    let c: { ok: boolean; issues: Issue[] };
    try {
      c = await api('GET', `/posts/${p.id}/check`);
    } catch (e) {
      after(p);
      throw new Error('Your draft is saved, but the check did not work. ' + (e as ApiError).message);
    }
    after(p, c.issues, c.ok ? p : null);
    if (!c.ok) toast('Saved as a draft. Fix the points marked "Must fix" before you approve it.', 'bad');
  };
  const locked = post && ['publishing', 'published', 'partly_published', 'needs_check'].includes(post.status);
  if (locked)
    return (
      <Note
        kind="info"
        action={
          <a className="btn" href={'#/post/' + post.id}>
            Open the post
          </a>
        }
      >
        This post was already sent, so it can no longer be edited.
      </Note>
    );
  return (
    <div className="stack">
      <Head
        title={post ? 'Edit post' : 'Create a post'}
        about={
          post && ['approved', 'scheduled'].includes(post.status)
            ? 'This post is approved. If you change it, you must approve it again.'
            : 'Nothing is published until you approve it.'
        }
      >
        {post && <Status s={post.status} />}
        <Btn busy={busy} disabled={!!post && !dirty} onClick={() => run(async () => after(await save()), 'Saved.')}>
          {dirty || !post ? 'Save' : 'Saved'}
        </Btn>
        <Btn tone="main" busy={busy} onClick={() => run(check)}>
          Check and approve
        </Btn>
      </Head>
      {post?.reviewNote && (
        <Note kind="warn">
          <b>Sent back:</b> {post.reviewNote}
        </Note>
      )}
      <div className="two">
        <div className="stack">
          {issues && (
            <section className="panel">
              <h2>Check result</h2>
              <Issues issues={issues} />
            </section>
          )}
          <section className="panel stack">
            <Area label="Text" rows={7} value={d.body} onChange={v => set('body', v)} placeholder="What do you want to say?" />
            {!!templates.data?.length && (
              <Field label="Start from a saved text">
                {f => (
                  <div className="row" style={{ flexWrap: 'nowrap' }}>
                    <select className="in" {...f} value={reuse} onChange={e => setReuse(e.target.value)}>
                      <option value="">Choose a saved text to add</option>
                      {templates.data!.map(t => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <Btn
                      disabled={!reuse}
                      onClick={() => {
                        const t = templates.data!.find(x => x.id === reuse);
                        if (t) set('body', d.body ? d.body + '\n\n' + t.body : t.body);
                        setReuse('');
                      }}
                    >
                      Add
                    </Btn>
                  </div>
                )}
              </Field>
            )}
            <div className="pair">
              <Text label="Hashtags" value={d.hashtags} onChange={v => set('hashtags', v)} hint="Separate them with a space or comma." />
              <Text label="Link" type="url" value={d.link} onChange={v => set('link', v)} placeholder="https://" />
            </div>
            <Text
              label="Title"
              value={d.title}
              onChange={v => set('title', v)}
              hint="Shown in your calendar. YouTube, Pinterest and WordPress also publish it."
            />
            <Check checked={d.aiLabel} onChange={v => set('aiLabel', v)} hint={'Adds the line "Made with help from AI." to the post.'}>
              Label as made with AI
            </Check>
          </section>
          <section className="panel stack tight">
            <header className="row between">
              <h2>Pictures and video</h2>
              <Btn onClick={() => setPicking(true)}>Choose from library</Btn>
            </header>
            {shots.length ? (
              <ul className="list">
                {shots.map((m, i) => (
                  <li key={m.id} className="row" style={{ flexWrap: 'nowrap' }}>
                    <Thumb m={m} />
                    <span className="grow clip">{m.name}</span>
                    <button
                      type="button"
                      className="btn icon plain"
                      aria-label={`Move ${m.name} earlier`}
                      aria-disabled={!i}
                      onClick={() =>
                        i > 0 &&
                        set(
                          'mediaIds',
                          d.mediaIds.map((x, n, a) => (n === i - 1 ? a[i]! : n === i ? a[i - 1]! : x)),
                        )
                      }
                    >
                      <ChevronUp size={18} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="btn icon plain"
                      aria-label={`Move ${m.name} later`}
                      aria-disabled={i === shots.length - 1}
                      onClick={() =>
                        i < shots.length - 1 &&
                        set(
                          'mediaIds',
                          d.mediaIds.map((x, n, a) => (n === i + 1 ? a[i]! : n === i ? a[i + 1]! : x)),
                        )
                      }
                    >
                      <ChevronDown size={18} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="btn icon plain"
                      aria-label={`Take ${m.name} out of this post`}
                      onClick={() =>
                        set(
                          'mediaIds',
                          d.mediaIds.filter(x => x !== m.id),
                        )
                      }
                    >
                      <X size={18} aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="soft">No files chosen. Several pictures become a carousel on networks that support it.</p>
            )}
          </section>
          <section className="panel">
            <fieldset>
              <legend>Where to publish</legend>
              {accounts.length ? (
                <ul className="list">
                  {accounts.map(a => {
                    const on = a.id in d.targets,
                      l = on ? limit(a) : null;
                    return (
                      <li key={a.id} className="stack tight">
                        <div className="row between">
                          <Check
                            checked={on}
                            onChange={v =>
                              setD(o => {
                                const t = { ...o.targets };
                                const youtube = { ...o.youtube };
                                if (v) {
                                  t[a.id] = '';
                                  if (a.network === 'youtube') youtube[a.id] ??= YT_DEFAULTS;
                                } else delete t[a.id];
                                return { ...o, targets: t, youtube };
                              })
                            }
                          >
                            <b>{a.label}</b> {a.handle} {a.mode === 'simulated' && <Simulated />}
                            {a.status !== 'connected' && <span className="tag bad">Reconnect first</span>}
                          </Check>
                          {l && (
                            <span className="num small" style={l.n > l.max ? { color: 'var(--red-text)', fontWeight: 700 } : undefined}>
                              {l.n} of {l.max}
                              {l.n > l.max ? ' characters, too long' : ' characters'}
                            </span>
                          )}
                        </div>
                        {on && (
                          <Own start={!!d.targets[a.id]}>
                            <summary className="small">Use a different text here</summary>
                            <Area
                              label={`Text for ${a.label} only`}
                              rows={4}
                              value={d.targets[a.id]!}
                              onChange={v => setD(o => ({ ...o, targets: { ...o.targets, [a.id]: v } }))}
                              hint="Leave empty to use the main text."
                            />
                          </Own>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <Note
                  kind="info"
                  action={
                    <a className="btn" href="#/accounts">
                      Add an account
                    </a>
                  }
                >
                  You need at least one account. A practice account is enough to try things.
                </Note>
              )}
            </fieldset>
          </section>
          {chosen
            .filter(a => a.network === 'youtube')
            .map(a => (
              <YouTubeSettings
                key={a.id}
                account={a}
                title={d.title}
                value={d.youtube[a.id] ?? YT_DEFAULTS}
                onChange={v => setD(o => ({ ...o, youtube: { ...o.youtube, [a.id]: v } }))}
              />
            ))}
          <section className="panel stack">
            <h2>Planning</h2>
            <div className="pair">
              <Field label="Planned date and time" hint={zoneName() + '. You confirm it when you approve.'}>
                {f => (
                  <input className="in" type="datetime-local" {...f} value={d.plannedAt} onChange={e => set('plannedAt', e.target.value)} />
                )}
              </Field>
              <div style={{ order: 1 }}>
                <NextFree brandId={brand.id} onPick={at => set('plannedAt', at)} />
              </div>
              <Pick
                label="Repeat"
                value={d.unit}
                onChange={v => set('unit', v)}
                options={[
                  ['none', 'Do not repeat'],
                  ['day', 'Every day or few days'],
                  ['week', 'Every week or few weeks'],
                  ['month', 'Every month or few months'],
                ]}
              />
            </div>
            {d.unit !== 'none' && (
              <div className="pair">
                <Field label={`Every how many ${d.unit}s`}>
                  {f => (
                    <input
                      className="in"
                      type="number"
                      min={1}
                      max={30}
                      {...f}
                      value={d.every}
                      onChange={e => set('every', Math.max(1, +e.target.value || 1))}
                    />
                  )}
                </Field>
                <Field label="Last day" hint="Your approval covers every repeat, with exactly the same content.">
                  {f => <input className="in" type="date" {...f} value={d.until} onChange={e => set('until', e.target.value)} />}
                </Field>
              </div>
            )}
            {!!campaigns.data?.length && (
              <Pick
                label="Campaign"
                value={d.campaignId}
                onChange={v => set('campaignId', v)}
                options={[['', 'No campaign'], ...campaigns.data.map(c => [c.id, c.name] as const)]}
              />
            )}
            <Check
              checked={d.evergreen}
              onChange={v => set('evergreen', v)}
              hint="Evergreen means it stays true for a long time. An automation can offer it to you again later."
            >
              Evergreen post
            </Check>
            {d.body.trim() && (
              <div>
                <Btn
                  tone="plain"
                  busy={busy}
                  onClick={() =>
                    run(
                      () =>
                        api('POST', '/templates', {
                          brandId: brand.id,
                          name: d.title.trim() || d.body.trim().slice(0, 50),
                          body: d.body.trim(),
                        }),
                      'Saved as a reusable text.',
                    )
                  }
                >
                  Save this text for reuse
                </Btn>
              </div>
            )}
          </section>
        </div>
        <aside className="stack tight" aria-label="Preview" style={{ position: 'sticky', top: 16 }}>
          <h2>Preview</h2>
          {shown ? (
            <>
              {chosen.length > 1 && (
                <div className="row">
                  {chosen.length <= 4 ? (
                    <Seg label="Preview for" value={shown.id} onChange={setTab} options={chosen.map(a => [a.id, a.label] as const)} />
                  ) : (
                    <Pick
                      label="Preview for"
                      value={shown.id}
                      onChange={setTab}
                      options={chosen.map(a => [a.id, `${a.label} ${a.handle}`] as const)}
                    />
                  )}
                </div>
              )}
              <Preview
                network={shown.network}
                handle={shown.handle}
                simulated={shown.mode === 'simulated'}
                title={d.title}
                media={shots}
                text={compose(base, d.targets[shown.id])}
              />
              <div className={'meter' + (limit(shown).n > limit(shown).max ? ' over' : '')} aria-hidden>
                <i style={{ width: `${Math.min(100, (limit(shown).n / limit(shown).max) * 100)}%` }} />
              </div>
              <p className="soft small">
                The text is exactly what will be sent. The layout is an approximation of {net(shown.network).label}.
              </p>
            </>
          ) : (
            <p className="soft">Choose an account to see the preview.</p>
          )}
          {d.plannedAt && (
            <p>
              Planned for <b>{when(d.plannedAt)}</b>
            </p>
          )}
        </aside>
      </div>
      {picking && (
        <Dialog wide title="Choose files" onClose={() => setPicking(false)}>
          {media.length ? (
            <div className="grid">
              {media.map(m => (
                <MediaTile
                  key={m.id}
                  m={m}
                  pressed={d.mediaIds.includes(m.id)}
                  onClick={() =>
                    set('mediaIds', d.mediaIds.includes(m.id) ? d.mediaIds.filter(x => x !== m.id) : [...d.mediaIds, m.id].slice(0, 10))
                  }
                />
              ))}
            </div>
          ) : (
            <p>
              Your library is empty. Add files on the <a href="#/media">Media library</a> page.
            </p>
          )}
          <div className="row between">
            <span>{d.mediaIds.length} of 10 chosen</span>
            <Btn tone="main" onClick={() => setPicking(false)}>
              Done
            </Btn>
          </div>
        </Dialog>
      )}
      {approving && <ApproveDialog post={approving} onClose={() => setApproving(null)} onDone={() => go('post/' + approving.id)} />}
    </div>
  );
}
