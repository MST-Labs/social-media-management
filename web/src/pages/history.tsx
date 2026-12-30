import { useState } from 'react';
import { q, useApi, when } from '../api.ts';
import type { Brand } from '../app.tsx';
import { Btn, Head, Load, Text } from '../ui.tsx';
export default function Log({ brand }: { brand: Brand }) {
  const [n, setN] = useState(100),
    [s, setS] = useState(''),
    l = useApi<{ id: number; at: string; actor: string; action: string; entity: string; detail: string }[]>(
      '/history' + q({ brandId: brand.id, limit: n }),
      30_000,
    );
  return (
    <div className="stack">
      <Head title="History" about="Everything that you, your AI assistants and the app did. It cannot be edited." />
      <Text label="Filter" type="search" value={s} onChange={setS} />
      <Load from={l}>
        {a => {
          const f = a.filter(x => `${x.actor} ${x.action} ${x.detail}`.toLowerCase().includes(s.toLowerCase()));
          return (
            <section className="panel stack">
              <div className="scroll" tabIndex={0} role="region" aria-label="History table">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Who</th>
                      <th>What</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {f.map(x => (
                      <tr key={x.id}>
                        <td className="num" style={{ whiteSpace: 'nowrap' }}>
                          {when(x.at)}
                        </td>
                        <td>{x.actor.replace(/^(\w+):/, (_, k) => (k === 'token' ? 'AI assistant ' : k === 'system' ? 'App: ' : ''))}</td>
                        <td>{x.action.replace(/[._]/g, ' ')}</td>
                        <td className="wrap">
                          {x.entity.startsWith('post:') && x.action !== 'post.deleted' ? (
                            <a href={'#/post/' + x.entity.slice(5)}>{x.detail || 'Open'}</a>
                          ) : (
                            x.detail
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!f.length && <p className="soft">Nothing found.</p>}
              {a.length >= n && n < 500 && (
                <div>
                  <Btn onClick={() => setN(500)}>Show more</Btn>
                </div>
              )}
            </section>
          );
        }}
      </Load>
    </div>
  );
}
