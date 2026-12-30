import { ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  type GoogleFlowView,
  tagLength,
  type YouTubeOptions,
  type YouTubePrivacy,
  YT_CATEGORIES,
} from '../../server/networks/youtube-options.ts';
import { api, guide, moment, useAction, useApi } from './api.ts';
import type { Account, Post } from './types.ts';
import { Btn, Check, Dialog, Field, Load, Note, Pick, Text } from './ui.tsx';

export const SEEN: Record<YouTubePrivacy, string> = {
  private: 'Private: only you can see it',
  unlisted: 'Unlisted: anyone with the address can see it',
  public: 'Public: everyone can find it',
};
const YN = (v: boolean | null) => (v === null ? 'Not answered yet' : v ? 'Yes' : 'No');
const QUESTIONS = [
  ['madeForKids', 'Is this video made for children?', 'YouTube wants the channel owner to answer this. The app never answers it for you.'],
  [
    'syntheticMedia',
    'Does it show realistic content that was changed or made with AI?',
    'For example a real person saying something they never said, or a realistic scene that did not happen. Clearly unrealistic animation is a "No".',
  ],
  ['paidPromotion', 'Does it contain paid promotion?', 'Choose "Yes" when a company paid you or gave you something for this video.'],
] as const;
function YesNo({
  label,
  hint,
  value,
  onChange,
  id,
}: {
  label: string;
  hint: string;
  value: boolean | null;
  onChange: (v: boolean) => void;
  id: string;
}) {
  return (
    <fieldset className="stack tight" aria-describedby={id + 'h'}>
      <legend>{label}</legend>
      <div className="row">
        {(
          [
            [true, 'Yes'],
            [false, 'No'],
          ] as const
        ).map(([v, t]) => (
          <label className="check" key={t}>
            <input type="radio" name={id} checked={value === v} onChange={() => onChange(v)} />
            <span>{t}</span>
          </label>
        ))}
        {value === null && <span className="tag warn">Choose one</span>}
      </div>
      <small className="hint" id={id + 'h'}>
        {hint}
      </small>
    </fieldset>
  );
}
/** The choices for one upload. The three questions have no answer until the owner gives one. */
export function YouTubeSettings({
  account,
  value: o,
  title,
  onChange,
}: {
  account: Account;
  value: YouTubeOptions;
  title: string;
  onChange: (o: YouTubeOptions) => void;
}) {
  const set = <K extends keyof YouTubeOptions>(k: K, v: YouTubeOptions[K]) => onChange({ ...o, [k]: v }),
    [tags, setTags] = useState(o.tags.join(', ')),
    n = tagLength(o.tags);
  return (
    <section className="panel stack" aria-label={`YouTube settings for ${account.handle}`}>
      <h2>
        YouTube settings <span className="soft">{account.handle}</span>
      </h2>
      <p className="soft small">
        The title of the post becomes the video title ({title.trim().length} of 100 characters). The text, link and hashtags become the
        description.
      </p>
      <Pick
        label="Who may see it"
        value={o.privacy}
        onChange={v => set('privacy', v)}
        options={(Object.keys(SEEN) as YouTubePrivacy[]).map(k => [k, SEEN[k]] as const)}
        hint="The first real upload must be private. The other choices open after YouTube has checked that video."
      />
      {QUESTIONS.map(([k, label, hint]) => (
        <YesNo key={k} id={`yt-${account.id}-${k}`} label={label} hint={hint} value={o[k]} onChange={v => set(k, v)} />
      ))}
      <div className="pair">
        <Pick label="Category" value={o.categoryId} onChange={v => set('categoryId', v)} options={Object.entries(YT_CATEGORIES)} />
        <Text
          label="Search tags (optional)"
          value={tags}
          onChange={v => {
            setTags(v);
            set('tags', [
              ...new Set(
                v
                  .split(',')
                  .map(t => t.trim())
                  .filter(Boolean),
              ),
            ]);
          }}
          hint={`Separate them with a comma. ${n} of 500 characters.`}
        />
      </div>
      <Check checked={o.notifySubscribers} onChange={v => set('notifySubscribers', v)} hint="Must stay off for the first test.">
        Tell my subscribers about this video
      </Check>
    </section>
  );
}
/** Everything about the upload that the owner approves. */
export function YouTubeSummary({ o }: { o: YouTubeOptions }) {
  return (
    <table className="small">
      <tbody>
        {(
          [
            ['Who may see it', SEEN[o.privacy]],
            ['Made for children', YN(o.madeForKids)],
            ['Realistic AI or altered content', YN(o.syntheticMedia)],
            ['Paid promotion', YN(o.paidPromotion)],
            ['Message to subscribers', o.notifySubscribers ? 'Yes' : 'No'],
            ['Category', YT_CATEGORIES[o.categoryId] ?? o.categoryId],
            ['Search tags', o.tags.join(', ') || 'None'],
          ] as const
        ).map(([k, v]) => (
          <tr key={k}>
            <th scope="row">{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
const STATE = {
  processing: ['info', 'YouTube received the video and is still processing it. This page looks again by itself.'],
  ready: ['ok', 'YouTube finished processing the video.'],
  failed: ['bad', 'YouTube could not use this video.'],
  gone: ['warn', 'YouTube no longer shows this video.'],
} as const;
/** What YouTube itself says, next to what was approved. */
export function YouTubeResult({ t }: { t: Post['targets'][number] }) {
  const r = t.remote,
    { run, busy } = useAction(),
    sent = t.status === 'published' && !t.simulated && t.remoteId !== 'owner_confirmed' && !t.removed;
  return (
    <>
      {t.upload && t.status === 'publishing' && (
        <div className="stack tight">
          <label htmlFor={'up' + t.id}>
            Uploading: {Math.floor((t.upload.sent / t.upload.total) * 100)}% of {(t.upload.total / 1e6).toFixed(1)} MB
          </label>
          <progress id={'up' + t.id} max={t.upload.total} value={t.upload.sent} style={{ width: '100%' }} />
        </div>
      )}
      {r && t.status === 'published' && (
        <>
          <Note kind={STATE[r.state][0]}>
            {STATE[r.state][1]}
            {r.detail && r.detail !== t.error ? ' ' + r.detail : ''}
          </Note>
          <table className="small">
            <tbody>
              {(
                [
                  ['Channel', `${r.channelTitle ?? 'Unknown'} (${r.channelId ?? 'no number'})`],
                  ['Video number', t.remoteId ?? 'Unknown'],
                  ['Who may see it', r.privacy ? SEEN[r.privacy] : 'Unknown'],
                  ['Checked at YouTube', moment(r.checkedAt)],
                ] as const
              ).map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td className="wrap">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {r.state !== 'gone' && t.remoteId && (
            <p>
              <a href={`https://studio.youtube.com/video/${encodeURIComponent(t.remoteId)}/edit`} target="_blank" rel="noreferrer">
                Open it in YouTube Studio <ExternalLink size={14} aria-hidden />
              </a>
            </p>
          )}
        </>
      )}
      {sent && (
        <div>
          <Btn busy={busy} onClick={() => run(() => api('POST', `/results/${t.id}/check`), 'Asked YouTube just now.')}>
            Check at YouTube now
          </Btn>
        </div>
      )}
      {t.youtube && (
        <details>
          <summary className="small">Settings you approved</summary>
          <YouTubeSummary o={t.youtube} />
        </details>
      )}
    </>
  );
}

const HERE = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
/** Google sign-in. Nothing is saved before the owner has said that the channel is right. */
export function GoogleConnect({ account, brandId, onClose }: { account?: Account; brandId: string; onClose: () => void }) {
  const client = useApi<{ ready: boolean; projectId: string | null }>(HERE ? '/google/client' : null),
    [flow, setFlow] = useState<GoogleFlowView | null>(null),
    [other, setOther] = useState(false),
    live = useApi<GoogleFlowView>(flow ? '/google/connect/' + flow.flow : null, 2000),
    { run, busy } = useAction(),
    open = useRef<string | null>(null);
  const s = live.data ?? flow,
    status = live.error && flow ? 'failed' : s?.status;
  useEffect(
    () => () => {
      if (open.current) void api('POST', `/google/connect/${open.current}/cancel`).catch(() => {});
    },
    [],
  );
  const read = (f: File | undefined) =>
    f &&
    run(async () => {
      if (f.size > 5000)
        throw new Error('That file is too large to be the Google file. Choose the file whose name starts with client_secret.');
      await api('POST', '/google/client', { json: await f.text() });
      setOther(false);
    }, 'The Google file is stored encrypted.');
  const start = () =>
    run(async () => {
      const f = await api<GoogleFlowView>('POST', '/google/connect', { brandId, ...(account ? { accountId: account.id } : {}) });
      open.current = f.flow;
      setFlow(f);
      if (f.url) window.open(f.url, '_blank', 'noopener,noreferrer');
    });
  const confirm = () =>
    run(async () => {
      await api('POST', `/google/connect/${s!.flow}/confirm`, { channelId: s!.channel!.id });
      open.current = null;
      onClose();
    }, 'YouTube is connected. Nothing was uploaded.');
  return (
    <Dialog title={account ? 'Reconnect YouTube' : 'Connect YouTube'} onClose={onClose}>
      {!HERE ? (
        <Note kind="warn">
          Do this on the computer where Social Media Management runs, at http://localhost. Google sends its answer to that computer only.
        </Note>
      ) : (
        <Load from={client}>
          {c =>
            !c.ready || other ? (
              <>
                <p>
                  You need your own free Google project once.{' '}
                  <a href={guide('youtube')} target="_blank" rel="noreferrer">
                    The guide shows every step
                  </a>
                  .
                </p>
                <p>
                  Then give the app the file you downloaded from Google. Its name starts with <b>client_secret</b>. You will find it in the
                  folder where you saved it.
                </p>
                <Field label="Google file" hint="The app stores it encrypted on this computer and never shows it again.">
                  {f => (
                    <input
                      className="in"
                      type="file"
                      accept=".json,application/json"
                      {...f}
                      disabled={busy}
                      onChange={e => {
                        void read(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  )}
                </Field>
                {other && (
                  <div className="row">
                    <Btn onClick={() => setOther(false)}>Keep the file I already gave</Btn>
                    <Btn
                      tone="danger"
                      busy={busy}
                      onClick={() =>
                        run(async () => {
                          await api('DELETE', '/google/client');
                          setOther(false);
                        }, 'The Google file is deleted from the app. A connected channel keeps working.')
                      }
                    >
                      Delete the stored Google file
                    </Btn>
                  </div>
                )}
              </>
            ) : (
              <div className="stack" aria-live="polite">
                {(!status || status === 'failed') && (
                  <>
                    {status === 'failed' && (
                      <Note kind="bad">{live.error ?? s?.message ?? 'The sign-in did not work.'} Nothing was saved.</Note>
                    )}
                    <p>
                      {account ? (
                        <>
                          Sign in again with the channel <b>{account.handle}</b>.
                        </>
                      ) : (
                        'A Google page opens in a new tab.'
                      )}{' '}
                      Choose the Google account that owns your YouTube channel. Google warns that it has not checked this app. That is
                      expected, because it is your own app in test mode.
                    </p>
                    <p>
                      <b>Leave both permissions ticked:</b> uploading videos, and viewing your YouTube account. The second one is only used
                      to see which channel this is, whether a video is ready, and its numbers.
                    </p>
                    <div className="row">
                      <Btn tone="main" busy={busy} onClick={start}>
                        {status === 'failed' ? 'Try again' : 'Sign in with Google'}
                      </Btn>
                      <Btn tone="plain" onClick={() => setOther(true)}>
                        Use another Google file
                      </Btn>
                    </div>
                  </>
                )}
                {(status === 'waiting' || status === 'checking') && (
                  <>
                    <Note kind="info">
                      {status === 'waiting'
                        ? 'Waiting for you to finish on the Google page. Then come back to this tab.'
                        : 'Google said yes. Looking up your channel.'}
                    </Note>
                    {status === 'waiting' && s?.url && (
                      <p>
                        No new tab?{' '}
                        <a href={s.url} target="_blank" rel="noopener noreferrer">
                          Open the Google page
                        </a>
                        . The sign-in stays open until {moment(s.expiresAt)}.
                      </p>
                    )}
                  </>
                )}
                {status === 'channel' && s?.channel && (
                  <>
                    <h3>Is this your channel?</h3>
                    <table>
                      <tbody>
                        <tr>
                          <th scope="row">Name</th>
                          <td>{s.channel.title}</td>
                        </tr>
                        <tr>
                          <th scope="row">Handle</th>
                          <td>{s.channel.handle || 'None'}</td>
                        </tr>
                        <tr>
                          <th scope="row">Channel number</th>
                          <td className="wrap">{s.channel.id}</td>
                        </tr>
                      </tbody>
                    </table>
                    <p>
                      <a href={s.channel.url} target="_blank" rel="noreferrer">
                        Look at the channel <ExternalLink size={14} aria-hidden />
                      </a>
                    </p>
                    <p>Nothing is saved until you say yes. Every upload goes to this channel only.</p>
                    <div className="row">
                      <Btn tone="main" busy={busy} onClick={confirm}>
                        Yes, connect this channel
                      </Btn>
                      <Btn busy={busy} onClick={start}>
                        No, choose another
                      </Btn>
                    </div>
                  </>
                )}
              </div>
            )
          }
        </Load>
      )}
      <p className="soft small">
        By using this connection you agree to the{' '}
        <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">
          YouTube Terms of Service
        </a>
        . See also the{' '}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
          Google Privacy Policy
        </a>
        . Social Media Management keeps your channel name, video numbers and results only on this computer. "Remove" ends the access at
        Google and deletes the channel name and the results. Your own posting history, with the address of each video, and older backups
        stay. You can also end the access at{' '}
        <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">
          your Google account
        </a>
        .
      </p>
    </Dialog>
  );
}
