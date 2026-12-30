import { useState } from 'react';
import { CATALOG, type CatalogEntry, CHECKED_ON } from '../../../server/networks/catalog.ts';
import { api, guide, moment, toast, useAction, useApi } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Account } from '../types.ts';
import { Btn, Dialog, Head, Load, Note, net, Simulated, Sure, Text } from '../ui.tsx';
import { GoogleConnect } from '../youtube.tsx';

const ACCESS = {
  open: 'Free and open',
  review: 'Needs approval by the network',
  partner: 'Needs approval by the network',
  paid: 'Paid, so switched off',
};
export default function Accounts({ brand }: { brand: Brand }) {
  const acc = useApi<Account[]>('/accounts?brandId=' + brand.id),
    [connect, setConnect] = useState<{ e: CatalogEntry; account?: Account } | null>(null),
    [info, setInfo] = useState<CatalogEntry | null>(null),
    { run, busy } = useAction();
  const practice = (e: CatalogEntry) =>
    run(() => api('POST', '/accounts/simulated', { brandId: brand.id, network: e.network }), `Practice account for ${e.label} added.`);
  const row = (e: CatalogEntry) => (
    <li key={e.network} className="row between">
      <div className="grow">
        <b>{e.label}</b>
        <br />
        <span className="soft small">
          {e.live ? 'Real publishing is built. ' + e.cost + '.' : `Practice only for now. ${ACCESS[e.access]}.`}
        </span>
      </div>
      <div className="row">
        {e.live && (
          <Btn tone="main" onClick={() => setConnect({ e })}>
            Connect<span className="sr"> {e.label}</span>
          </Btn>
        )}
        <Btn busy={busy} onClick={() => practice(e)}>
          Add practice account<span className="sr"> for {e.label}</span>
        </Btn>
        <Btn tone="plain" onClick={() => setInfo(e)}>
          Rules and costs<span className="sr"> of {e.label}</span>
        </Btn>
      </div>
    </li>
  );
  return (
    <div className="stack">
      <Head title="Social accounts" about="A practice account behaves like a real one, but nothing leaves this computer." />
      <Load from={acc}>
        {l =>
          l.length ? (
            <section className="panel">
              <h2>Your accounts</h2>
              <ul className="list">
                {l.map(a => (
                  <Acc key={a.id} a={a} onReconnect={() => setConnect({ e: net(a.network), account: a })} />
                ))}
              </ul>
            </section>
          ) : (
            <Note>You have no accounts yet. Start with a practice account below.</Note>
          )
        }
      </Load>
      <section className="panel">
        <h2>Ready for real publishing</h2>
        <p className="soft">
          Built from the official documentation and tested with imitation networks, not with every real one. You connect your own accounts
          with your own keys. Start with one small test post on each network.
        </p>
        <ul className="list">{CATALOG.filter(e => e.live).map(row)}</ul>
      </section>
      <section className="panel">
        <h2>Practice only for now</h2>
        <p className="soft">
          These networks want a developer account, a review or a payment before an app may post. The rules, limits and planning already work
          here; the real connection is not built. Instagram also needs your pictures on a public web address, and TikTok does not accept
          apps for one person.
        </p>
        <ul className="list">{CATALOG.filter(e => !e.live).map(row)}</ul>
      </section>
      {connect?.e.network === 'youtube' && <GoogleConnect account={connect.account} brandId={brand.id} onClose={() => setConnect(null)} />}
      {connect && connect.e.network !== 'youtube' && (
        <Connect key={connect.e.network} brand={brand} {...connect} onClose={() => setConnect(null)} />
      )}
      {info && (
        <Dialog title={`${info.label}: rules and costs`} onClose={() => setInfo(null)}>
          <table>
            <tbody>
              {(
                [
                  ['Account you need', info.accountType],
                  ['Cost', info.cost],
                  ['Limits', info.quota],
                  ['Approval', info.approval],
                  ['Results', info.metrics],
                  ['Inbox', info.inbox],
                  [
                    'Text limit used here',
                    `${info.maxText} characters${info.captionWithMedia ? `, ${info.captionWithMedia} with a picture` : ''}`,
                  ],
                  ['Checked on ' + CHECKED_ON, info.checked],
                ] as const
              ).map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <a href={info.docs} target="_blank" rel="noreferrer">
              Official page of {info.label}
            </a>
          </p>
        </Dialog>
      )}
    </div>
  );
}
/** "Name (@handle)". Only the handle when there is no other name; on YouTube the two are separate things, so both show. */
const called = (a: Account) =>
  a.displayName && a.displayName !== a.handle && (a.network === 'youtube' || '@' + a.displayName !== a.handle)
    ? `${a.displayName} (${a.handle})`
    : a.handle;
function Acc({ a, onReconnect }: { a: Account; onReconnect: () => void }) {
  const { run, busy } = useAction(),
    [edit, setEdit] = useState(false),
    [n, setN] = useState(String(a.dailyLimit)),
    who = (
      <span className="sr">
        {' '}
        {a.label} {a.handle}
      </span>
    );
  return (
    <li className="stack tight">
      <div className="row between">
        <div className="grow">
          <b>{a.label}</b> {called(a)}
          <br />
          <span className="soft small">
            {a.mode === 'live' ? `Last checked ${moment(a.lastCheckedAt)}. ` : ''}At most {a.dailyLimit} posts a day.
            {a.signInUntil && a.status === 'connected'
              ? ` Google ends this sign-in around ${moment(a.signInUntil)}. Then press Reconnect.`
              : ''}
          </span>
        </div>
        <span className="row">
          {a.mode === 'simulated' ? (
            <Simulated />
          ) : a.status === 'connected' ? (
            <span className="tag ok">Connected</span>
          ) : (
            <span className="tag bad">Reconnect</span>
          )}
          {a.paused && <span className="tag warn">Paused</span>}
        </span>
      </div>
      {a.lastError && <Note kind="warn">{a.lastError}</Note>}
      <div className="row">
        {a.mode === 'live' && (
          <>
            <Btn
              busy={busy}
              onClick={() =>
                run(async () => {
                  const r = await api<Account>('POST', `/accounts/${a.id}/check`);
                  if (r.lastError) throw new Error(r.lastError);
                  setTimeout(
                    () =>
                      toast(
                        r.handle !== a.handle || r.displayName !== a.displayName
                          ? `The connection works. The account is now called ${called(r)}.`
                          : 'The connection works.',
                      ),
                    80,
                  );
                })
              }
            >
              Check now{who}
            </Btn>
            <Btn tone={a.status === 'connected' ? undefined : 'main'} onClick={onReconnect}>
              Reconnect{who}
            </Btn>
          </>
        )}
        <Btn
          busy={busy}
          onClick={() =>
            run(
              () => api('PATCH', '/accounts/' + a.id, { paused: !a.paused }),
              a.paused ? 'Account is active again.' : 'Account paused. Its posts wait.',
            )
          }
        >
          {a.paused ? 'Continue' : 'Pause'}
          {who}
        </Btn>
        <Btn onClick={() => setEdit(!edit)} aria-expanded={edit}>
          Daily limit{who}
        </Btn>
        <Sure
          busy={busy}
          yes={<>Yes, remove {a.handle}</>}
          onYes={() =>
            void run(async () => {
              const r = await api<{ notes: string[] }>('DELETE', '/accounts/' + a.id);
              if (r.notes.length) setTimeout(() => r.notes.forEach(n => toast(n, 'bad')), 200); /* stays until it is closed */
            }, 'Account removed and its saved sign-in erased.')
          }
        >
          Remove{who}
        </Sure>
      </div>
      {edit && (
        <form
          className="row"
          style={{ alignItems: 'end' }}
          onSubmit={e => {
            e.preventDefault();
            void run(() => api('PATCH', '/accounts/' + a.id, { dailyLimit: +n }), 'Daily limit saved.').then(ok => ok && setEdit(false));
          }}
        >
          <Text label="Most posts per day" type="number" min={1} max={100} value={n} onChange={setN} />
          <Btn type="submit" busy={busy}>
            Save
          </Btn>
        </form>
      )}
    </li>
  );
}
function Connect({ e, account, brand, onClose }: { e: CatalogEntry; account?: Account; brand: Brand; onClose: () => void }) {
  const [v, setV] = useState<Record<string, string>>({}),
    { run, busy } = useAction();
  return (
    <Dialog title={`${account ? 'Reconnect' : 'Connect'} ${e.label}`} onClose={onClose}>
      <p>
        {e.accountType}. {e.cost}.
      </p>
      <section>
        <h3>Do this first</h3>
        <ol>
          {e.setup?.map(s => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <p>
          <a href={guide(e.network)} target="_blank" rel="noreferrer">
            Full guide for {e.label}
          </a>
        </p>
      </section>
      <form
        className="stack"
        autoComplete="off"
        onSubmit={x => {
          x.preventDefault();
          void run(
            () => api('POST', '/accounts/connect', { brandId: brand.id, network: e.network, credentials: v, accountId: account?.id }),
            `${e.label} is connected.`,
          ).then(ok => ok && onClose());
        }}
      >
        {e.fields?.map(f => (
          <Text
            key={f.key}
            label={f.label}
            hint={f.help}
            type={f.secret ? 'password' : 'text'}
            autoComplete="off"
            required
            placeholder={f.placeholder}
            value={v[f.key] ?? ''}
            onChange={t => setV(o => ({ ...o, [f.key]: t }))}
          />
        ))}
        <Note>
          The app checks the sign-in without posting anything, then stores it encrypted on this computer. Real publishing stays off until
          you turn it on in Settings.
        </Note>
        <div className="row">
          <Btn type="submit" tone="main" busy={busy}>
            Check and connect
          </Btn>
          <Btn tone="plain" onClick={onClose}>
            Cancel
          </Btn>
        </div>
      </form>
    </Dialog>
  );
}
