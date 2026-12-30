import { useState } from 'react';
import type { listHooks } from '../../../server/hooks.ts';
import { api, moment, useAction, useApi } from '../api.ts';
import type { Brand } from '../app.tsx';
import { Btn, Check, Head, Load, NewHeading, Note, Pick, Sure, Text } from '../ui.tsx';
import { Code } from './connect.tsx';

type Hook = ReturnType<typeof listHooks>[number];
type Kind = Hook['kind'];
type Ev = Hook['events'][number];
const EV: [Ev, string][] = [
  ['approval', 'A post waits for your approval'],
  ['problem', 'Something needs your attention'],
  ['published', 'A real post was published'],
  ['message', 'New comments or messages arrived'],
  ['practice', 'A practice post finished'],
];
const KIND: Record<Kind, { label: string; hint: string; ph: string; steps: string[] }> = {
  ntfy: {
    label: 'My phone, with the free app ntfy',
    hint: 'Starts with https://ntfy.sh/',
    ph: 'https://ntfy.sh/your-secret-topic',
    steps: [
      'Install the app "ntfy" from the App Store on your iPhone.',
      'Open it, press the plus sign and use the topic from the address below. Turn on notifications when the phone asks.',
      'Press "Add" here, then "Send a test".',
    ],
  },
  discord: {
    label: 'A Discord channel',
    hint: 'Starts with https://discord.com/api/webhooks/',
    ph: 'https://discord.com/api/webhooks/',
    steps: [
      'In Discord, open the settings of the channel, then Integrations, then Webhooks.',
      'Make a webhook and copy its URL.',
      'Paste it below.',
    ],
  },
  slack: {
    label: 'A Slack channel',
    hint: 'Starts with https://hooks.slack.com/',
    ph: 'https://hooks.slack.com/services/',
    steps: ['In Slack, make an app with "Incoming Webhooks" and choose the channel.', 'Copy the webhook URL and paste it below.'],
  },
  json: {
    label: 'Another program (webhook)',
    hint: 'A public https address. Addresses inside your home network are refused.',
    ph: 'https://',
    steps: [
      'For programmers: each event is sent as JSON with POST and signed as described at standardwebhooks.com. You see the signing key once, after adding.',
    ],
  },
};
const topic = () =>
  'https://ntfy.sh/smm-' + [...crypto.getRandomValues(new Uint8Array(18))].map(b => 'abcdefghijkmnpqrstuvwxyz23456789'[b & 31]).join('');
export default function Notify({ brand }: { brand: Brand }) {
  const l = useApi<Hook[]>('/notifications?brandId=' + brand.id, 20_000),
    [kind, setKind] = useState<Kind>('ntfy'),
    [url, setUrl] = useState(topic),
    [name, setName] = useState(''),
    [ev, setEv] = useState<Ev[]>(['approval', 'problem', 'published']),
    [secret, setSecret] = useState(''),
    { run, busy } = useAction(),
    k = KIND[kind];
  return (
    <div className="stack">
      <Head
        title="Notifications"
        about="Get a short message on your phone or in a chat when something happens, also when Social Media Management is not on your screen."
      />
      {secret && (
        <section className="panel stack">
          <NewHeading>Signing key for your program</NewHeading>
          <Note kind="warn">
            You see this key only once. Your program uses it to check that a message really came from Social Media Management.
          </Note>
          <Code text={secret} />
          <div>
            <Btn onClick={() => setSecret('')}>I saved the key</Btn>
          </div>
        </section>
      )}
      <div className="two">
        <section className="panel">
          <h2>Active notifications</h2>
          <Load from={l}>
            {h =>
              h.length ? (
                <ul className="list">
                  {h.map(x => (
                    <li key={x.id} className="stack tight">
                      <div className="row between">
                        <div className="grow">
                          <b>{x.name}</b>
                          <br />
                          <span className="soft small">
                            {KIND[x.kind].label}. {x.events.map(e => EV.find(y => y[0] === e)?.[1]).join('. ')}.
                          </span>
                        </div>
                        {!x.enabled ? (
                          <span className="tag warn">Paused</span>
                        ) : x.lastStatus === 'failed' ? (
                          <span className="tag bad">Last one failed</span>
                        ) : x.lastAt ? (
                          <span className="tag ok">Works</span>
                        ) : (
                          <span className="tag">Not used yet</span>
                        )}
                      </div>
                      {x.lastStatus === 'failed' && x.lastError && <Note kind="warn">{x.lastError}</Note>}
                      {x.lastAt && <span className="soft small">Last message: {moment(x.lastAt)}</span>}
                      <div className="row">
                        <Btn busy={busy} onClick={() => run(() => api('POST', `/notifications/${x.id}/test`), `Test sent to ${x.name}.`)}>
                          Send a test<span className="sr"> to {x.name}</span>
                        </Btn>
                        <Btn
                          busy={busy}
                          onClick={() =>
                            run(
                              () => api('PATCH', '/notifications/' + x.id, { enabled: !x.enabled }),
                              x.enabled ? 'Paused.' : 'Active again.',
                            )
                          }
                        >
                          {x.enabled ? 'Pause' : 'Continue'}
                          <span className="sr"> {x.name}</span>
                        </Btn>
                        <Sure
                          busy={busy}
                          yes={<>Yes, remove {x.name}</>}
                          onYes={() => void run(() => api('DELETE', '/notifications/' + x.id), 'Notification removed.')}
                        >
                          Remove<span className="sr"> {x.name}</span>
                        </Sure>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="soft">You get no notifications yet.</p>
              )
            }
          </Load>
        </section>
        <form
          className="panel stack"
          autoComplete="off"
          onSubmit={e => {
            e.preventDefault();
            void run(async () => {
              const r = await api<{ secret: string | null }>('POST', '/notifications', { brandId: brand.id, kind, name, url, events: ev });
              setSecret(r.secret ?? '');
              setName('');
              setUrl(kind === 'ntfy' ? topic() : '');
              if (r.secret) scrollTo(0, 0);
            }, 'Added. Now send a test.');
          }}
        >
          <h2>Add a notification</h2>
          <Pick
            label="Send it to"
            value={kind}
            onChange={v => {
              setKind(v);
              setUrl(v === 'ntfy' ? topic() : '');
            }}
            options={(Object.keys(KIND) as Kind[]).map(x => [x, KIND[x].label] as const)}
          />
          <ol>
            {k.steps.map(s => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <Text label="Address" required value={url} onChange={setUrl} hint={k.hint} placeholder={k.ph} />
          {kind === 'ntfy' && (
            <p className="soft small">
              The topic is the part after https://ntfy.sh/. It works like a password: anyone who knows it can read these messages.
            </p>
          )}
          <Text label="Name" maxLength={60} value={name} onChange={setName} placeholder={kind === 'ntfy' ? 'My iPhone' : ''} />
          <fieldset>
            <legend>When</legend>
            {EV.map(([x, t]) => (
              <Check key={x} checked={ev.includes(x)} onChange={v => setEv(o => (v ? [...o, x] : o.filter(y => y !== x)))}>
                {t}
              </Check>
            ))}
          </fieldset>
          <Note>
            A notification holds the title or first words of a post, the account name or the problem. It passes through the service you
            choose here.
          </Note>
          <div>
            <Btn type="submit" tone="main" busy={busy} disabled={!ev.length}>
              Add
            </Btn>
          </div>
        </form>
      </div>
    </div>
  );
}
