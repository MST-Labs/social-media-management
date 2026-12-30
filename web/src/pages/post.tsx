import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import type { Issue } from '../../../server/posts.ts';
import { api, go, moment, nowLocal, toast, useAction, useApi, when, zoneName } from '../api.ts';
import { NextFree } from '../slots.tsx';
import type { Account, Post, SettingsData } from '../types.ts';
import {
  allSim,
  Btn,
  Check,
  Dialog,
  Field,
  Head,
  Issues,
  Load,
  Note,
  name,
  net,
  Preview,
  Simulated,
  Status,
  statusOf,
  Text,
} from '../ui.tsx';
import { SEEN, YouTubeResult, YouTubeSummary } from '../youtube.tsx';

/** Who will see it. Only YouTube has a choice; everywhere else a post is public. */
const seen = (t: Post['targets'][number]) =>
  `${net(t.network).label} (${t.handle})${t.youtube ? ': ' + SEEN[t.youtube.privacy].toLowerCase() : ''}`;
const isPublic = (t: Post['targets'][number]) => (t.youtube?.privacy ?? 'public') === 'public';
/** The chosen moment counts, not the one that was stored before. */
const SignInEnds = ({ post, at }: { post: Post; at: string }) => (
  <>
    {post.targets
      .filter(t => t.signInUntil && at && at > t.signInUntil)
      .map(t => (
        <Note key={t.id} kind="warn">
          Google ends the sign-in of {net(t.network).label} ({t.handle}) around {when(t.signInUntil!)}, which is before this time. Press
          Reconnect on the Social accounts page before the post is due, or it is held back.
        </Note>
      ))}
  </>
);
/** Shows exactly what will be sent before the owner says yes. */
export function ApproveDialog({ post, onClose, onDone }: { post: Post; onClose: () => void; onDone: () => void }) {
  const check = useApi<{ ok: boolean; issues: Issue[] }>(`/posts/${post.id}/check`),
    [at, setAt] = useState(post.scheduledLocal ?? post.plannedLocal ?? ''),
    { run, busy } = useAction(),
    s = useApi<SettingsData>('/settings'),
    live = post.targets.filter(t => t.mode === 'live'),
    held = post.targets.filter(t => t.paused);
  const approve = (scheduleAt: string | null) =>
    run(
      () => api('POST', `/posts/${post.id}/approve`, { scheduleAt, contentHash: post.contentHash }),
      scheduleAt ? `Approved. It goes out ${when(scheduleAt)}.` : 'Approved. Pick a date when you are ready.',
    ).then(ok => {
      if (ok) {
        onClose();
        onDone();
      }
    });
  return (
    <Dialog wide title="Approve this post" onClose={onClose}>
      <Note kind={live.length ? 'warn' : 'info'}>
        {live.length ? (
          <>
            <b>{live.some(isPublic) ? 'This will be public' : 'This will really be sent'}</b> to {live.map(seen).join(', ')}. Check the
            text, pictures and settings.
          </>
        ) : (
          'All chosen accounts are practice accounts. Nothing is really published.'
        )}
      </Note>
      {(s.data?.paused || held.length > 0) && (
        <Note kind="warn">
          {s.data?.paused ? 'Publishing is paused in Settings.' : `Paused: ${held.map(t => t.handle).join(', ')}.`} The post waits, and is
          held back if it is more than 30 minutes late.
        </Note>
      )}
      <div className="two even">
        {post.targets.map(t => (
          <div key={t.id} className="stack tight">
            <Preview
              network={t.network}
              handle={t.handle}
              text={t.finalText}
              media={post.media}
              title={post.title}
              simulated={t.mode === 'simulated'}
            />
            {t.youtube && <YouTubeSummary o={t.youtube} />}
          </div>
        ))}
      </div>
      <Load from={check}>
        {c => (
          <>
            <Issues issues={c.issues} />
            {post.recurrence && (
              <Note kind="info">
                This post repeats every {post.recurrence.every} {post.recurrence.unit}(s) until {post.recurrence.until}. You approve all
                repeats at once.
              </Note>
            )}
            <Field label="Date and time" hint={zoneName() + '.'}>
              {f => <input className="in" type="datetime-local" {...f} value={at} onChange={e => setAt(e.target.value)} />}
            </Field>
            <div>
              <NextFree brandId={post.brandId} onPick={setAt} />
            </div>
            <SignInEnds post={post} at={at} />
            <div className="row">
              <Btn tone="main" busy={busy} disabled={!c.ok || !at} onClick={() => approve(at)}>
                Approve and schedule
              </Btn>
              <Btn busy={busy} disabled={!c.ok} onClick={() => approve(null)}>
                Approve without a date
              </Btn>
              <Btn tone="plain" onClick={onClose}>
                Cancel
              </Btn>
            </div>
            {(!c.ok || !at) && (
              <p className="soft">
                {!c.ok
                  ? 'Fix the points marked "Must fix" first. Close this window and press Edit.'
                  : 'Choose a date and time to schedule it, or approve it without a date.'}
              </p>
            )}
          </>
        )}
      </Load>
    </Dialog>
  );
}
export function MoveDialog({ post, now, start, onClose }: { post: Post; now?: string; start?: string; onClose: () => void }) {
  const first = post.status === 'approved',
    real = post.targets.filter(t => t.mode === 'live'),
    [at, setAt] = useState(start || (post.scheduledLocal ?? post.plannedLocal ?? (now ? now.slice(0, 16) : ''))),
    { run, busy } = useAction();
  return (
    <Dialog title={first ? 'Choose when it goes out' : 'Change the date'} onClose={onClose}>
      <p>{name(post)}</p>
      {first && (
        <Note kind={real.length ? 'warn' : 'info'}>
          You already approved this post, but it has no publishing time.{' '}
          {real.length ? (
            <>
              <b>{real.some(isPublic) ? 'It becomes public' : 'It is really sent'}</b> at the time you save here, to{' '}
              {real.map(seen).join(', ')}.
            </>
          ) : (
            'The practice run starts at the time you save here.'
          )}
        </Note>
      )}
      <Field label="New date and time" hint={zoneName() + '.'}>
        {f => <input className="in" type="datetime-local" data-first {...f} value={at} onChange={e => setAt(e.target.value)} />}
      </Field>
      <div className="row">
        <Btn
          tone="main"
          busy={busy}
          disabled={!at}
          onClick={() =>
            run(() => movePost(post, at), first ? `Scheduled. It goes out ${when(at)}.` : `Moved to ${when(at)}.`).then(
              ok => ok && onClose(),
            )
          }
        >
          {first ? 'Schedule it' : 'Save'}
        </Btn>
        <Btn tone="plain" onClick={onClose}>
          Cancel
        </Btn>
      </div>
    </Dialog>
  );
}
export const canMove = (p: Post) => ['draft', 'in_review', 'approved', 'scheduled'].includes(p.status);
export const movePost = (p: Post, at: string) =>
  ['approved', 'scheduled'].includes(p.status)
    ? api('POST', `/posts/${p.id}/schedule`, { at })
    : api('PATCH', '/posts/' + p.id, { plannedAt: at });

export default function PostPage({ id }: { id: string }) {
  const p = useApi<Post>('/posts/' + id, 10_000);
  return <Load from={p}>{x => <Detail p={x} />}</Load>;
}
function Detail({ p }: { p: Post }) {
  const { run, busy } = useAction(),
    [dlg, setDlg] = useState<'' | 'approve' | 'back' | 'move' | 'reuse' | 'delete'>(''),
    [note, setNote] = useState(''),
    sent = ['publishing', 'published', 'partly_published', 'needs_check'].includes(p.status),
    open = ['draft', 'in_review'].includes(p.status),
    close = () => setDlg('');
  const off = async (skip: boolean) => {
    let next: string | null = null;
    const ok = await run(async () => {
      next = (await api<{ nextAt: string | null }>('POST', `/posts/${p.id}/unschedule`, { skip })).nextAt;
    });
    if (ok)
      toast(
        'Taken off the calendar. It is still approved. ' +
          (next
            ? `The next date of this repeat is ${when(next)}${skip ? '.' : ' and is still on the calendar. Open that one to stop it.'}`
            : p.recurrence
              ? 'No later dates follow.'
              : ''),
      );
  };
  return (
    <div className="stack">
      <Head
        title={name(p)}
        about={
          <>
            {statusOf(p.status, allSim(p))?.help}{' '}
            {p.scheduledLocal ? `Time: ${when(p.scheduledLocal)}.` : p.plannedLocal ? `Planned for ${when(p.plannedLocal)}.` : ''}
          </>
        }
      >
        <Status s={p.status} sim={allSim(p)} />
        {!sent && (
          <a className="btn" href={'#/edit/' + p.id}>
            Edit
          </a>
        )}
        {open && (
          <Btn tone="main" onClick={() => setDlg('approve')}>
            Review and approve
          </Btn>
        )}
        {p.status === 'approved' && (
          <Btn tone="main" onClick={() => setDlg('move')}>
            Pick a date
          </Btn>
        )}
      </Head>
      <div className="row">
        {p.status === 'draft' && (
          <Btn busy={busy} onClick={() => run(() => api('POST', `/posts/${p.id}/submit`), 'Sent to the approval list.')}>
            Send to approval list
          </Btn>
        )}
        {['in_review', 'approved', 'scheduled'].includes(p.status) && <Btn onClick={() => setDlg('back')}>Send back to draft</Btn>}
        {p.status === 'scheduled' && (
          <>
            <Btn onClick={() => setDlg('move')}>Change the date</Btn>
            {p.recurrence ? (
              <>
                <Btn busy={busy} onClick={() => void off(true)}>
                  Skip only this date
                </Btn>
                <Btn busy={busy} onClick={() => void off(false)}>
                  Stop the repeat
                </Btn>
              </>
            ) : (
              <Btn busy={busy} onClick={() => void off(false)}>
                Take off the calendar
              </Btn>
            )}
          </>
        )}
        <Btn busy={busy} onClick={() => run(async () => go('edit/' + (await api<Post>('POST', `/posts/${p.id}/copy`)).id), 'Copy made.')}>
          Make a copy
        </Btn>
        <Btn onClick={() => setDlg('reuse')}>Reuse for other accounts</Btn>
        {!sent && (
          <Btn tone="danger" onClick={() => setDlg('delete')}>
            Delete
          </Btn>
        )}
      </div>
      <div className="two">
        <section className="stack" aria-label="Accounts">
          {p.targets.length ? p.targets.map(t => <Result key={t.id} t={t} p={p} />) : <Note kind="info">No account chosen yet.</Note>}
        </section>
        <aside className="stack">
          <section className="panel">
            <h2>Details</h2>
            <ul className="list">
              <li>
                Made by {p.createdBy.replace(/^\w+:/, '')}, {moment(p.createdAt)}
              </li>
              {p.approvedAt && (
                <li>
                  Approved by {p.approvedBy?.replace(/^\w+:/, '')}, {moment(p.approvedAt)}
                </li>
              )}
              {p.recurrence && (
                <li>
                  Repeats every {p.recurrence.every} {p.recurrence.unit}(s) until {p.recurrence.until}
                </li>
              )}
              <li>
                AI label: {p.aiLabel ? 'on' : 'off'}
                {p.aiAssisted ? '. AI helped write this.' : ''}
              </li>
              {p.evergreen && <li>Evergreen</li>}
              {p.sourcePostId && (
                <li>
                  <a href={'#/post/' + p.sourcePostId}>Made from an earlier post</a>
                </li>
              )}
            </ul>
          </section>
          {p.sources.length > 0 && (
            <section className="panel">
              <h2>Sources used for research</h2>
              <ul className="list">
                {(p.sources as { title: string; url: string }[]).map((s, i) => (
                  <li key={i}>
                    <a href={/^https?:/.test(s.url) ? s.url : undefined} target="_blank" rel="noreferrer">
                      {s.title}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
      {dlg === 'approve' && <ApproveDialog post={p} onClose={close} onDone={() => {}} />}
      {dlg === 'move' && <MoveDialog post={p} onClose={close} />}
      {dlg === 'back' && (
        <Dialog title="Send back to draft" onClose={close}>
          <Text label="What should change? (optional)" value={note} onChange={setNote} />
          <div className="row">
            <Btn
              tone="main"
              busy={busy}
              onClick={() => run(() => api('POST', `/posts/${p.id}/reject`, { note }), 'Back in your drafts.').then(ok => ok && close())}
            >
              Send back
            </Btn>
            <Btn tone="plain" onClick={close}>
              Cancel
            </Btn>
          </div>
        </Dialog>
      )}
      {dlg === 'delete' && (
        <Dialog title="Delete this post?" onClose={close}>
          <p>"{name(p)}" will be removed. This cannot be undone. If it may already have been sent, the app keeps it.</p>
          {p.recurrence && p.status === 'scheduled' && (
            <Note kind="info">
              This post repeats. Deleting it also stops the later dates that are not on the calendar yet. To leave out one date, close this
              window and choose "Skip only this date".
            </Note>
          )}
          <div className="row">
            <Btn
              tone="danger"
              busy={busy}
              onClick={() =>
                run(() => api('DELETE', '/posts/' + p.id), 'Post deleted.').then(ok => {
                  if (ok) go('posts');
                })
              }
            >
              Delete for good
            </Btn>
            <Btn onClick={close}>Keep it</Btn>
          </div>
        </Dialog>
      )}
      {dlg === 'reuse' && <Reuse p={p} onClose={close} />}
    </div>
  );
}
function Reuse({ p, onClose }: { p: Post; onClose: () => void }) {
  const acc = useApi<Account[]>('/accounts?brandId=' + p.brandId),
    [ids, setIds] = useState<string[]>([]),
    { run, busy } = useAction();
  return (
    <Dialog title="Reuse for other accounts" onClose={onClose}>
      <p>
        This makes a new draft of your own post. If the text is too long for a network, an AI assistant can shorten it, or you can edit it
        yourself.
      </p>
      <Load from={acc}>
        {a => (
          <fieldset>
            <legend>Accounts</legend>
            {a.map(x => (
              <Check key={x.id} checked={ids.includes(x.id)} onChange={v => setIds(o => (v ? [...o, x.id] : o.filter(i => i !== x.id)))}>
                {x.label} {x.handle} {x.mode === 'simulated' && <Simulated />}
              </Check>
            ))}
          </fieldset>
        )}
      </Load>
      <div className="row">
        <Btn
          tone="main"
          busy={busy}
          disabled={!ids.length}
          onClick={() =>
            run(async () => {
              const r = await api<{ post: Post }>('POST', `/posts/${p.id}/repurpose`, { accountIds: ids });
              onClose();
              go('edit/' + r.post.id);
            }, 'New draft made.')
          }
        >
          Make the draft
        </Btn>
        <Btn tone="plain" onClick={onClose}>
          Cancel
        </Btn>
      </div>
    </Dialog>
  );
}
function Result({ t, p }: { t: Post['targets'][number]; p: Post }) {
  const { run, busy } = useAction(),
    [url, setUrl] = useState(''),
    [ask, setAsk] = useState<'' | 'ask' | 'plan' | 'back'>(''),
    [at, setAt] = useState(() => (p.scheduledLocal && p.scheduledLocal > nowLocal() ? p.scheduledLocal : '')),
    s = useApi<SettingsData>('/settings'),
    decide = (action: string, done: string, more: object = {}) =>
      run(() => api('POST', `/results/${t.id}/decide`, { action, ...(url ? { url } : {}), ...more }), done),
    held = s.data?.paused || t.paused;
  return (
    <section className="panel stack tight">
      <header className="row between">
        <h2>{net(t.network).label}</h2>
        <span className="row">
          {t.mode === 'simulated' && <Simulated />}
          <Status s={t.status} sim={t.simulated} />
          {t.status === 'published' && t.remote && ['failed', 'gone'].includes(t.remote.state) && (
            <span className="tag bad">{t.remote.state === 'failed' ? 'Failed at YouTube' : 'No longer on YouTube'}</span>
          )}
        </span>
      </header>
      {t.status === 'published' &&
        (t.simulated ? (
          <Note kind="info">Practice run finished. Nothing was sent to {net(t.network).label}.</Note>
        ) : (
          <p>
            {t.remoteId === 'owner_confirmed'
              ? 'You confirmed this post yourself.'
              : t.remote
                ? 'Uploaded to YouTube.'
                : t.confirmedAt
                  ? `Confirmed by the network, ${moment(t.confirmedAt)}.`
                  : 'Accepted by the network. This app has not checked that it is visible, so open it once to be sure.'}{' '}
            {t.url && (
              <a href={t.url} target="_blank" rel="noreferrer">
                See the post <ExternalLink size={14} aria-hidden />
              </a>
            )}
          </p>
        ))}
      {t.error && (
        <Note kind={t.status === 'failed' ? 'bad' : 'warn'}>
          {t.error}
          {t.nextAttemptLocal && t.status === 'scheduled' ? ` Next try: ${when(t.nextAttemptLocal)}. Tries so far: ${t.attempts}.` : ''}
        </Note>
      )}
      {t.status === 'needs_check' && (
        <>
          <p>
            Open your {net(t.network).label} account and look whether this post is there. Then choose. The app never sends it again by
            itself, so you cannot get a double post by accident.
            {t.network === 'youtube' && (
              <>
                {' '}
                A private video is only visible in{' '}
                <a href="https://studio.youtube.com" target="_blank" rel="noreferrer">
                  YouTube Studio
                </a>
                , under Content.
              </>
            )}
          </p>
          <Text label="Web address of the post, if you found it (optional)" type="url" value={url} onChange={setUrl} />
        </>
      )}
      {t.network === 'youtube' && <YouTubeResult t={t} />}
      {t.status === 'closed' && <p>You decided not to send this.</p>}
      {['needs_check', 'failed', 'missed', 'closed'].includes(t.status) &&
        (ask === 'plan' ? (
          <div className="stack tight">
            <Field label="New date and time" hint={zoneName() + '. The text and pictures stay as you approved them.'}>
              {f => <input className="in" type="datetime-local" data-first {...f} value={at} onChange={e => setAt(e.target.value)} />}
            </Field>
            <div>
              <NextFree brandId={p.brandId} onPick={setAt} />
            </div>
            {held && <Note kind="warn">Publishing is paused. Continue it before that time, or the post is held back again.</Note>}
            <div className="row">
              <Btn
                tone="main"
                busy={busy}
                disabled={!at}
                onClick={() => decide('send_again', `Scheduled. It goes out ${when(at)}.`, { at }).then(ok => ok && setAsk(''))}
              >
                Schedule it
              </Btn>
              <Btn onClick={() => setAsk('back')}>Cancel</Btn>
            </div>
          </div>
        ) : ask === 'ask' ? (
          <Note kind="warn">
            <p>Send this to {t.handle} now?</p>
            <div className="row" style={{ marginTop: 8 }}>
              <Btn
                tone="main"
                busy={busy}
                onClick={() =>
                  decide(
                    'send_again',
                    held
                      ? 'It will be sent when publishing continues. After 30 minutes it is held back again.'
                      : 'It will be sent within a few seconds.',
                  ).then(() => setAsk(''))
                }
              >
                Yes, send now
              </Btn>
              <Btn autoFocus onClick={() => setAsk('back')}>
                No
              </Btn>
            </div>
          </Note>
        ) : (
          <div className="row">
            {t.status === 'needs_check' && (
              <Btn tone="main" busy={busy} onClick={() => decide('mark_published', 'Marked as published.')}>
                It is there
              </Btn>
            )}
            {p.approvedAt && (
              <Btn busy={busy} autoFocus={ask === 'back'} onClick={() => setAsk('ask')}>
                {t.status === 'needs_check' ? 'It is not there, send now' : 'Send now'}
              </Btn>
            )}
            {p.approvedAt && (
              <Btn busy={busy} onClick={() => setAsk('plan')}>
                {t.status === 'needs_check' ? 'It is not there, pick a new time' : 'Pick a new time'}
              </Btn>
            )}
            {t.status !== 'closed' && (
              <Btn busy={busy} onClick={() => decide('give_up', 'Closed without sending.')}>
                Do not send
              </Btn>
            )}
          </div>
        ))}
      {t.status === 'scheduled' && p.status === 'publishing' && (
        <div>
          <Btn busy={busy} onClick={() => decide('give_up', 'The app will not try again.')}>
            Stop trying
          </Btn>
        </div>
      )}
      <Preview network={t.network} handle={t.handle} text={t.finalText} media={p.media} title={p.title} />
    </section>
  );
}
