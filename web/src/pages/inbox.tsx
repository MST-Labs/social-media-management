import { useState } from 'react';
import { api, moment, useAction, useApi } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Account, Message, Rule } from '../types.ts';
import { Area, Btn, Dialog, Empty, Head, Load, Note, net, Pick, Text } from '../ui.tsx';

const S: Record<string, [string, string]> = {
  new: ['New', 'info'],
  draft_ready: ['Draft reply ready', 'warn'],
  replied: ['Answered', 'ok'],
  closed: ['Done', ''],
  sending: ['Sending', 'info'],
  check: ['Check on the network', 'warn'],
  failed: ['Reply not sent', 'bad'],
};
export default function InboxPage({ brand }: { brand: Brand }) {
  const [show, setShow] = useState<'' | 'new' | 'draft_ready' | 'replied' | 'closed'>(''),
    l = useApi<Message[]>(`/inbox?brandId=${brand.id}${show && '&status=' + show}`, 20_000),
    acc = useApi<Account[]>('/accounts?brandId=' + brand.id),
    rules = useApi<Rule[]>('/keyword-rules?brandId=' + brand.id),
    { run, busy } = useAction(),
    [add, setAdd] = useState(false),
    live = acc.data?.filter(a => a.mode === 'live') ?? [];
  return (
    <div className="stack">
      <Head title="Inbox" about="Comments, mentions and messages. A reply goes out only when you press Send.">
        <Btn
          tone="main"
          busy={busy}
          disabled={!live.length}
          onClick={() =>
            run(async () => {
              const r = await api<{ added: number; failed: string[] }>('POST', '/inbox/sync', { brandId: brand.id });
              if (r.failed.length) throw new Error(r.failed.join(' '));
            }, 'Inbox is up to date.')
          }
        >
          Fetch messages now
        </Btn>
      </Head>
      {acc.data && !live.length && (
        <Note
          action={
            <a className="btn" href="#/accounts">
              Social accounts
            </a>
          }
        >
          Connect a real account to receive messages here. Practice accounts have no inbox.
        </Note>
      )}
      <div className="two">
        <section className="stack">
          <Pick
            label="Show"
            value={show}
            onChange={setShow}
            options={[
              ['', 'All messages'],
              ['new', 'New'],
              ['draft_ready', 'Draft reply ready'],
              ['replied', 'Answered'],
              ['closed', 'Done'],
            ]}
          />
          <Load from={l}>{m => (m.length ? m.map(x => <Msg key={x.id} m={x} />) : <Empty>No messages here.</Empty>)}</Load>
        </section>
        <aside className="stack">
          <section className="panel stack tight">
            <header className="row between">
              <h2>Keyword replies</h2>
              <Btn onClick={() => setAdd(true)}>Add</Btn>
            </header>
            <p className="soft">When a message contains a word, the app prepares a reply for you. You still check and send it.</p>
            <Load from={rules}>
              {r => (
                <ul className="list">
                  {r.map(k => (
                    <li key={k.id} className="row between">
                      <div className="grow">
                        <b>{k.keyword}</b>
                        <br />
                        <span className="soft">{k.reply}</span>
                      </div>
                      <Btn tone="plain" busy={busy} onClick={() => run(() => api('DELETE', '/keyword-rules/' + k.id), 'Rule removed.')}>
                        Remove<span className="sr"> {k.keyword}</span>
                      </Btn>
                    </li>
                  ))}
                </ul>
              )}
            </Load>
          </section>
          {live.length > 0 && (
            <section className="panel">
              <h2>What arrives here</h2>
              <ul className="list">
                {live.map(a => (
                  <li key={a.id}>
                    <b>{a.label}:</b> {net(a.network).inbox}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
      {add && <AddRule brand={brand} onClose={() => setAdd(false)} />}
    </div>
  );
}
function Msg({ m }: { m: Message }) {
  const [text, setText] = useState((m.draft as string) ?? ''),
    [base, setBase] = useState(text),
    { run, busy } = useAction(),
    [s, t] = S[m.status] ?? [m.status, ''],
    done = ['replied', 'closed', 'sending', 'check'].includes(m.status);
  // A new draft from an assistant only appears when you have not typed anything yourself.
  if (((m.draft as string) ?? '') !== base) {
    setBase((m.draft as string) ?? '');
    if (text === base) setText((m.draft as string) ?? '');
  }
  return (
    <article className="panel stack tight">
      <header className="row between">
        <h2>{m.author}</h2>
        <span className={'tag ' + t}>{s}</span>
      </header>
      <p className="soft small">
        {net(m.network).label}, {m.kind}, {moment(m.receivedAt)}{' '}
        {m.url && /^https:/.test(m.url) && (
          <a href={m.url} target="_blank" rel="noreferrer">
            Open on the network
          </a>
        )}
      </p>
      <p className="wrap">{m.text}</p>
      {m.error && <Note kind="warn">{m.error}</Note>}
      {m.status === 'replied' ? (
        <p className="soft">
          Your answer, {moment(m.repliedAt)}: {m.draft}
        </p>
      ) : (
        !done && (
          <>
            <Area
              label="Your reply"
              rows={3}
              value={text}
              onChange={setText}
              hint={m.draftBy ? `Draft by ${String(m.draftBy).replace(/^\w+:/, '')}. Check it before you send.` : undefined}
            />
            <div className="row">
              <Btn
                tone="main"
                busy={busy}
                disabled={!text.trim()}
                onClick={() =>
                  run(async () => {
                    const r = await api<Message>('POST', `/inbox/${m.id}/send`, { text: text.trim() });
                    if (r.status !== 'replied') throw new Error('The reply was not confirmed. ' + (r.error ?? ''));
                  }, 'Reply sent.')
                }
              >
                Send reply
              </Btn>
              <Btn busy={busy} onClick={() => run(() => api('POST', `/inbox/${m.id}/ask-ai`), 'Your AI assistant will write a draft.')}>
                Ask AI for a draft
              </Btn>
              <Btn tone="plain" busy={busy} onClick={() => run(() => api('POST', `/inbox/${m.id}/close`), 'Marked as done.')}>
                Mark as done
              </Btn>
            </div>
          </>
        )
      )}
      {m.status === 'check' && (
        <div className="row">
          <Btn busy={busy} onClick={() => run(() => api('POST', `/inbox/${m.id}/close`), 'Marked as done.')}>
            I looked, mark as done
          </Btn>
        </div>
      )}
    </article>
  );
}
function AddRule({ brand, onClose }: { brand: Brand; onClose: () => void }) {
  const [k, setK] = useState(''),
    [r, setR] = useState(''),
    { run, busy } = useAction();
  return (
    <Dialog title="Add a keyword reply" onClose={onClose}>
      <Text label="Word" value={k} onChange={setK} placeholder="price" />
      <Area label="Reply to prepare" value={r} onChange={setR} />
      <div className="row">
        <Btn
          tone="main"
          busy={busy}
          disabled={k.trim().length < 2 || !r.trim()}
          onClick={() =>
            run(() => api('POST', '/keyword-rules', { brandId: brand.id, keyword: k, reply: r }), 'Rule added.').then(ok => ok && onClose())
          }
        >
          Save
        </Btn>
      </div>
    </Dialog>
  );
}
