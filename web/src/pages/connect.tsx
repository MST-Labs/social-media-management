import { useState } from 'react';
import { api, moment, toast, useAction, useApi } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { SettingsData } from '../types.ts';
import { Btn, Check, copyText, Head, Load, NewHeading, Note, Pick, Text } from '../ui.tsx';

const SC = [
  ['read', 'Read', 'See posts, brands, sources and results.'],
  ['draft', 'Write drafts', 'Make and edit drafts, graphics and draft replies.'],
  ['approve', 'Approve', 'Approve posts. For your own scripts only: never for posts an AI wrote, and AI assistants do not get this tool.'],
  ['publish', 'Schedule', 'Put posts that you approved on the calendar.'],
] as const;
type Scope = (typeof SC)[number][0];
export const Code = ({ text }: { text: string }) => (
  <div className="stack tight">
    <pre>{text}</pre>
    <div>
      <Btn
        onClick={async () => {
          if (await copyText(text)) toast('Copied.');
          else toast('Your browser did not allow copying. Select the text and press Ctrl+C.', 'bad');
        }}
      >
        Copy
      </Btn>
    </div>
  </div>
);
export default function Connect({ brand }: { brand: Brand }) {
  const l =
      useApi<{ id: string; name: string; scopes: string[]; brand: string | null; createdAt: string; lastUsedAt: string | null }[]>(
        '/tokens',
      ),
    s = useApi<SettingsData>('/settings'),
    [name, setName] = useState(''),
    [sc, setSc] = useState<Scope[]>(['read', 'draft']),
    [only, setOnly] = useState<'one' | 'all'>('one'),
    [made, setMade] = useState<{ key: string; name: string } | null>(null),
    { run, busy } = useAction(),
    url = location.origin + '/mcp',
    id = 'social-media-management';
  const stdio =
    s.data && made
      ? {
          command: 'node',
          args: [[s.data.appFolder, 'server', 'mcp-stdio.ts'].join(s.data.appFolder.includes('\\') ? '\\' : '/')],
          env: { SMM_TOKEN: made.key },
        }
      : null;
  return (
    <div className="stack">
      <Head
        title="Connect an AI assistant"
        about="Lets Claude or another assistant work in Social Media Management through MCP, a standard way for AI apps to use other apps. You can stop a connection at any moment."
      />
      {made && stdio && (
        <section className="panel stack">
          <NewHeading>Your new key for {made.name}</NewHeading>
          <Note kind="warn">You see this key only once. Treat it like a password: do not share it or post it anywhere.</Note>
          <Code text={made.key} />
          <details>
            <summary>Claude Desktop</summary>
            <ol>
              <li>In Claude Desktop, open Settings, then Developer, then Edit Config. A folder opens.</li>
              <li>Open the file claude_desktop_config.json with a plain text editor, such as Notepad.</li>
              <li>Add the block below. If the file already has "mcpServers", add only the "{id}" part inside it.</li>
              <li>Save the file, close Claude Desktop completely and open it again.</li>
            </ol>
            <Code text={JSON.stringify({ mcpServers: { [id]: stdio } }, null, 2)} />
          </details>
          <details>
            <summary>Claude Code</summary>
            <p>Run this in a terminal where the claude command works. Social Media Management must be open.</p>
            <Code text={`claude mcp add --transport http ${id} ${url} --header "Authorization: Bearer ${made.key}"`} />
          </details>
          <details>
            <summary>Codex and other apps on this computer</summary>
            <p>
              For Codex, add this to the file .codex\config.toml in your user folder. Other apps ask for the same three things: command,
              argument and the SMM_TOKEN setting.
            </p>
            <Code
              text={`[mcp_servers.${id}]\ncommand = "node"\nargs = [${JSON.stringify(stdio.args[0])}]\nenv = { SMM_TOKEN = "${made.key}" }`}
            />
          </details>
          <details>
            <summary>ChatGPT and Claude on the web or phone</summary>
            <p>
              These run on the internet and cannot reach this computer. They need Social Media Management on a server with a public https
              address and a sign-in system called OAuth, which is not built yet.
            </p>
          </details>
          <div>
            <Btn onClick={() => setMade(null)}>I saved the key</Btn>
          </div>
        </section>
      )}
      <div className="two">
        <section className="panel">
          <h2>Active connections</h2>
          <Load from={l}>
            {t =>
              t.length ? (
                <ul className="list">
                  {t.map(x => (
                    <li key={x.id} className="row between">
                      <div className="grow">
                        <b>{x.name}</b>
                        <br />
                        <span className="soft small">
                          May: {x.scopes.map(k => SC.find(y => y[0] === k)?.[1].toLowerCase()).join(', ')}.{' '}
                          {x.brand ? `Only ${x.brand}` : 'All brands'}. Last used: {moment(x.lastUsedAt)}
                        </span>
                      </div>
                      <Btn tone="danger" busy={busy} onClick={() => run(() => api('DELETE', '/tokens/' + x.id), 'Connection stopped.')}>
                        Stop<span className="sr"> {x.name}</span>
                      </Btn>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="soft">No assistant is connected.</p>
              )
            }
          </Load>
        </section>
        <form
          className="panel stack"
          onSubmit={e => {
            e.preventDefault();
            void run(async () => {
              const r = await api<{ key: string }>('POST', '/tokens', {
                name: name.trim(),
                scopes: sc,
                brandId: only === 'one' ? brand.id : null,
              });
              setMade({ key: r.key, name: name.trim() });
              setName('');
              scrollTo(0, 0);
            }, 'Connection made.');
          }}
        >
          <h2>New connection</h2>
          <Text label="Name" required value={name} onChange={setName} placeholder="Claude Desktop" />
          <Pick
            label="Works in"
            value={only}
            onChange={setOnly}
            options={[
              ['one', `Only ${brand.name}`],
              ['all', 'All brands'],
            ]}
          />
          <fieldset>
            <legend>What it may do</legend>
            {SC.map(([k, t, h]) => (
              <Check
                key={k}
                checked={sc.includes(k)}
                disabled={k === 'read'}
                onChange={v => setSc(o => (v ? [...o, k] : o.filter(x => x !== k)))}
                hint={h}
              >
                {t}
              </Check>
            ))}
          </fieldset>
          <div>
            <Btn type="submit" tone="main" busy={busy}>
              Make the key
            </Btn>
          </div>
        </form>
      </div>
      <section className="panel">
        <h2>For programmers</h2>
        <p>
          The REST API uses the same keys. Its full description is at{' '}
          <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
            /api/v1/openapi.json
          </a>
          .
        </p>
      </section>
    </div>
  );
}
