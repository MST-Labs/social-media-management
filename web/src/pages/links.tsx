import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useState } from 'react';
import type { getLinkPage } from '../../../server/linkpage.ts';
import { api, mayLeave, useAction, useApi, useDirty } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { MediaItem } from '../types.ts';
import { Area, Btn, Dialog, Empty, Head, Load, Note, Text, Thumb } from '../ui.tsx';
import { MediaTile } from './media.tsx';

type Page = ReturnType<typeof getLinkPage>;
export default function Links({ brand }: { brand: Brand }) {
  const p = useApi<Page>('/link-page?brandId=' + brand.id),
    media = useApi<MediaItem[]>('/media?brandId=' + brand.id);
  return <Load from={p}>{d => <Load from={media}>{m => <Form key={brand.id} brand={brand} start={d} media={m} />}</Load>}</Load>;
}
let n = 0;
const keyed = (l: Page['items']) => l.map(x => ({ ...x, key: ++n }));
function Form({ brand, start, media }: { brand: Brand; start: Page; media: MediaItem[] }) {
  const [title, setTitle] = useState<string>(start.title),
    [about, setAbout] = useState<string>(start.about),
    [imageId, setImage] = useState(start.imageId),
    [items, setItems] = useState(() => keyed(start.items)),
    [has, setHas] = useState(!!start.savedAt),
    [picking, setPicking] = useState(false),
    { run, busy } = useAction();
  const body = { title, about, imageId, items: items.map(({ label, url }) => ({ label, url })) },
    now = JSON.stringify(body),
    [saved, setSaved] = useState(now),
    dirty = now !== saved,
    image = media.find(m => m.id === imageId),
    url = '/link-page/' + brand.id;
  useDirty(dirty);
  const edit = (k: number, v: Partial<Page['items'][number]>) => setItems(l => l.map(x => (x.key === k ? { ...x, ...v } : x))),
    move = (i: number, by: number) =>
      setItems(l => {
        const o = [...l],
          [x] = o.splice(i, 1);
        o.splice(i + by, 0, x!);
        return o;
      });
  return (
    <div className="stack">
      <Head title="Link page" about="One small page with all your links, for the address in your profile. People also call it link in bio.">
        <Btn
          tone="main"
          busy={busy}
          disabled={has && !dirty}
          onClick={() =>
            run(async () => {
              await api('POST', '/link-page', { brandId: brand.id, ...body });
              setSaved(now);
              setHas(true);
            }, 'Link page saved.')
          }
        >
          {has && !dirty ? 'Saved' : 'Save'}
        </Btn>
      </Head>
      <div className="two">
        <section className="panel stack">
          <Text label="Title" maxLength={100} value={title} onChange={setTitle} />
          <Area label="Short text" rows={3} maxLength={500} value={about} onChange={setAbout} placeholder="What people find here" />
          <div className="row">
            <Thumb m={image} />
            <Btn onClick={() => setPicking(true)}>{image ? 'Change picture' : 'Choose a picture'}</Btn>
            {imageId && (
              <Btn tone="plain" onClick={() => setImage(null)}>
                No picture
              </Btn>
            )}
          </div>
          <h2>Links</h2>
          {items.length ? (
            <ul className="list">
              {items.map((x, i) => (
                <li key={x.key} className="stack tight">
                  <div className="pair">
                    <Text label={`Text of link ${i + 1}`} maxLength={100} value={x.label} onChange={v => edit(x.key, { label: v })} />
                    <Text label={`Address of link ${i + 1}`} value={x.url} onChange={v => edit(x.key, { url: v })} placeholder="https://" />
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn icon plain"
                      aria-label={`Move link ${i + 1} up`}
                      aria-disabled={!i}
                      onClick={() => i > 0 && move(i, -1)}
                    >
                      <ChevronUp size={18} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="btn icon plain"
                      aria-label={`Move link ${i + 1} down`}
                      aria-disabled={i === items.length - 1}
                      onClick={() => i < items.length - 1 && move(i, 1)}
                    >
                      <ChevronDown size={18} aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="btn icon plain"
                      aria-label={`Remove link ${i + 1}`}
                      onClick={() => setItems(l => l.filter(y => y.key !== x.key))}
                    >
                      <X size={18} aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Add your website, shop or newest video.</Empty>
          )}
          <div>
            <Btn disabled={items.length >= 50} onClick={() => setItems(l => [...l, ...keyed([{ label: '', url: '' }])])}>
              Add a link
            </Btn>
          </div>
        </section>
        <div className="stack">
          <section className="panel stack tight">
            <h2>Look at it</h2>
            {has ? (
              <>
                <p>
                  The page uses the colours of your <a href="#/brand">brand</a>. A colour that is hard to read is replaced by black or
                  white.
                </p>
                {dirty && <Note kind="warn">Save first to see your changes.</Note>}
                <div className="row">
                  <a className="btn" href={url} target="_blank" rel="noreferrer">
                    Open the page
                  </a>
                  <a className="btn" href={url + '?download=1'} download="links.html">
                    Download the file
                  </a>
                </div>
              </>
            ) : (
              <p className="soft">Save the page first. Then you can open and download it.</p>
            )}
          </section>
          <section className="panel stack tight">
            <h2>Put it online</h2>
            <p>
              Social Media Management does not publish this page. You download one file, links.html, and place it on your own website. Your
              website address with /links.html behind it is then the address for your profiles.
            </p>
            <p className="soft">The file holds no trackers and needs nothing else. After a change you download it and place it again.</p>
          </section>
        </div>
      </div>
      {picking && (
        <Dialog wide title="Choose a picture" onClose={() => setPicking(false)}>
          {media.some(m => m.kind === 'image') ? (
            <div className="grid">
              {media
                .filter(m => m.kind === 'image')
                .map(m => (
                  <MediaTile
                    key={m.id}
                    m={m}
                    pressed={m.id === imageId}
                    onClick={() => {
                      setImage(m.id);
                      setPicking(false);
                    }}
                  />
                ))}
            </div>
          ) : (
            <p>
              Your library has no pictures. Add one on the{' '}
              <a
                href="#/media"
                onClick={e => {
                  if (!mayLeave()) e.preventDefault();
                }}
              >
                Media library
              </a>{' '}
              page.
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}
