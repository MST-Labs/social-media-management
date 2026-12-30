import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { type ApiError, api, go, q, toast, upload, useAction, useApi } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { MediaItem } from '../types.ts';
import { Area, Btn, Check, Dialog, Empty, Head, Load, list, Note, Pick, Sure, Text, Thumb } from '../ui.tsx';

const RIGHTS = [
  ['unknown', 'Not recorded yet'],
  ['owned', 'I made it or I own it'],
  ['licensed', 'I have a licence'],
  ['permission', 'The owner gave permission'],
  ['public_domain', 'Public domain (free for everyone)'],
  ['restricted', 'Do not use'],
] as const;
const okRights = (m: MediaItem) => !['unknown', 'restricted'].includes(m.rights);
export const MediaTile = ({ m, pressed, onClick }: { m: MediaItem; pressed?: boolean; onClick: () => void }) => (
  <button type="button" className="tile" aria-pressed={pressed} onClick={onClick}>
    <Thumb m={m} className="pic" />
    <span className="cap">
      <b className="clip">{m.name}</b>
      <span className={'tag ' + (okRights(m) ? 'ok' : m.rights === 'restricted' ? 'bad' : 'warn')}>
        {okRights(m) ? 'Allowed to use' : m.rights === 'restricted' ? 'Do not use' : 'Rights unknown'}
      </span>
      {m.aiGenerated && <span className="tag info">Made with AI</span>}
    </span>
  </button>
);
export default function MediaPage({ brand }: { brand: Brand }) {
  const [search, setSearch] = useState(''),
    [kind, setKind] = useState<'' | 'image' | 'video'>(''),
    [category, setCategory] = useState(''),
    all = useApi<MediaItem[]>('/media?brandId=' + brand.id),
    l = useApi<MediaItem[]>('/media' + q({ brandId: brand.id, search, kind, category }), 20_000),
    [open, setOpen] = useState(''),
    [many, setMany] = useState<string[] | null>(null),
    [tool, setTool] = useState<'' | 'cards' | 'show'>(''),
    [up, setUp] = useState(''),
    input = useRef<HTMLInputElement>(null);
  const add = async (files: File[]) => {
    const notes: string[] = [];
    let n = 0;
    for (const [i, f] of files.entries()) {
      setUp(`Uploading ${i + 1} of ${files.length}: ${f.name}`);
      try {
        const r = await upload(brand.id, f);
        if (r.duplicate) notes.push(`"${f.name}" is already in your library.`);
        else {
          n++;
          if (r.similar?.length) notes.push(`"${f.name}" looks almost the same as "${r.similar.join('", "')}".`);
        }
      } catch (e) {
        toast(`${f.name}: ${(e as ApiError).message}`, 'bad');
      }
    }
    setUp('');
    if (n || notes.length)
      toast(
        [n ? `${n} ${n === 1 ? 'file' : 'files'} added. Record who owns ${n === 1 ? 'it' : 'them'} before you publish.` : '', ...notes]
          .filter(Boolean)
          .join(' '),
      );
  };
  const item = all.data?.find(m => m.id === open);
  return (
    <div
      className="stack"
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={e => {
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          void add([...e.dataTransfer.files]);
        }
      }}
    >
      <Head title="Media library" about="Your pictures and videos. Originals are never changed: every new shape is a copy.">
        <Btn onClick={() => setTool('cards')}>Make graphics from text</Btn>
        <Btn onClick={() => setMany(many ? null : [])}>{many ? 'Stop selecting' : 'Select several'}</Btn>
        <Btn tone="main" busy={!!up} icon={<Upload size={18} aria-hidden />} onClick={() => input.current?.click()}>
          Add files
        </Btn>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
          onChange={e => {
            void add([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </Head>
      <div role="status">{up && <Note>{up}</Note>}</div>
      <div className="pair">
        <Text label="Search" type="search" value={search} onChange={setSearch} />
        <div className="pair">
          <Pick
            label="Type"
            value={kind}
            onChange={setKind}
            options={[
              ['', 'All'],
              ['image', 'Pictures'],
              ['video', 'Videos'],
            ]}
          />
          <Pick
            label="Category"
            value={category}
            onChange={setCategory}
            options={[
              ['', 'All'],
              ...[...new Set(all.data?.map(m => m.category as string).filter(Boolean))].sort().map(c => [c, c] as const),
            ]}
          />
        </div>
      </div>
      {many && (
        <Note
          action={
            <div className="row">
              <Btn disabled={!many.length} onClick={() => go('create?media=' + many.join(','))}>
                Use in a post
              </Btn>
              <Btn disabled={many.length < 2} onClick={() => setTool('show')}>
                Make a slideshow video
              </Btn>
            </div>
          }
        >
          {many.length} selected, in the order you tapped them.
        </Note>
      )}
      <Load from={l}>
        {m =>
          m.length ? (
            <div className="grid">
              {m.map(x => (
                <MediaTile
                  key={x.id}
                  m={x}
                  pressed={many ? many.includes(x.id) : undefined}
                  onClick={() =>
                    many ? setMany(many.includes(x.id) ? many.filter(i => i !== x.id) : [...many, x.id].slice(0, 10)) : setOpen(x.id)
                  }
                />
              ))}
            </div>
          ) : (
            <Empty action={<Btn onClick={() => input.current?.click()}>Add files</Btn>}>
              {search || kind || category ? 'Nothing matches these filters.' : 'Your library is empty. Drop files here or press Add files.'}
            </Empty>
          )
        }
      </Load>
      {item && <Item key={item.id} m={item} onClose={() => setOpen('')} onOpen={setOpen} />}
      {tool === 'cards' && <Cards brand={brand} onClose={() => setTool('')} />}
      {tool === 'show' && many && (
        <Slideshow
          ids={many}
          onClose={() => {
            setTool('');
            setMany(null);
          }}
        />
      )}
    </div>
  );
}
const RATIOS = [
  ['4:5', 'Tall, 4:5 (feeds)'],
  ['1:1', 'Square, 1:1'],
  ['9:16', 'Full phone screen, 9:16 (Reels, Shorts, Stories)'],
  ['16:9', 'Wide, 16:9 (YouTube)'],
  ['2:3', 'Pin, 2:3 (Pinterest)'],
] as const;
type Ratio = (typeof RATIOS)[number][0];
function Item({ m, onClose, onOpen }: { m: MediaItem; onClose: () => void; onOpen: (id: string) => void }) {
  const [f, setF] = useState({
      name: m.name as string,
      alt: m.alt as string,
      category: m.category as string,
      tags: m.tags.join(', '),
      rights: m.rights as (typeof RIGHTS)[number][0],
      rightsOwner: m.rightsOwner as string,
      rightsNote: m.rightsNote as string,
      sourceUrl: m.sourceUrl as string,
      aiGenerated: m.aiGenerated,
    }),
    [ratio, setRatio] = useState<Ratio>('4:5'),
    [mode, setMode] = useState<'fit' | 'crop'>('fit'),
    [cues, setCues] = useState(''),
    [first] = useState(() => JSON.stringify(f)),
    { run, busy } = useAction(),
    set = (k: keyof typeof f) => (v: any) => setF(o => ({ ...o, [k]: v }));
  const save = () => api('PATCH', '/media/' + m.id, { ...f, tags: list(f.tags) }),
    keep = async () => {
      if (JSON.stringify(f) !== first) await save();
    };
  const parse = () =>
    cues
      .split('\n')
      .filter(x => x.trim())
      .map(line => {
        const x = /^\s*(\d+(?:[.,]\d+)?)\s*-\s*(\d+(?:[.,]\d+)?)\s+(.+)$/.exec(line);
        if (!x) throw new Error(`I cannot read this line: "${line}". Write it like: 0-3 Welcome to our shop`);
        return { start: +x[1]!.replace(',', '.'), end: +x[2]!.replace(',', '.'), text: x[3]!.trim() };
      });
  return (
    <Dialog wide title={m.name} onClose={onClose}>
      <div className="two even">
        <div className="stack">
          {m.kind === 'video' ? (
            <video src={'/media/' + m.id} controls preload="metadata" aria-label={m.alt || m.name} style={{ maxHeight: 420 }} />
          ) : (
            <img src={'/media/' + m.id} alt={m.alt || m.name} style={{ maxHeight: 420, objectFit: 'contain' }} />
          )}
          <p className="soft num">
            {m.width} × {m.height} pixels, {(m.bytes / 1e6).toFixed(1)} MB{m.duration ? `, ${Math.round(m.duration)} seconds` : ''}
          </p>
          <section className="stack tight">
            <h3>Make a copy in another shape</h3>
            <Pick label="Shape" value={ratio} onChange={setRatio} options={RATIOS} />
            <Pick
              label="How"
              value={mode}
              onChange={setMode}
              options={[
                ['fit', 'Keep everything and fill the edges'],
                ['crop', 'Fill the frame and cut the edges'],
              ]}
            />
            <div>
              <Btn
                busy={busy}
                onClick={() =>
                  run(async () => {
                    await keep();
                    onOpen((await api<{ media: MediaItem }>('POST', `/media/${m.id}/reshape`, { ratio, mode })).media.id);
                  }, 'Copy added to your library.')
                }
              >
                Make the copy
              </Btn>
            </div>
          </section>
          <section className="stack tight">
            <h3>Make a smaller copy</h3>
            <p className="soft">
              {m.kind === 'video'
                ? 'An MP4 with the same shape. Use it when a network says the video is too large or the wrong type. This can take a few minutes.'
                : 'A JPG with the same shape, at most 2 MB. Use it when a network says the picture is too large.'}
            </p>
            <div>
              <Btn
                busy={busy}
                onClick={() =>
                  run(async () => {
                    await keep();
                    onOpen((await api<{ media: MediaItem }>('POST', `/media/${m.id}/smaller`)).media.id);
                  }, 'Smaller copy added to your library.')
                }
              >
                Make a smaller copy
              </Btn>
            </div>
          </section>
          {m.kind === 'video' && (
            <section className="stack tight">
              <h3>Put captions in the video</h3>
              <p className="soft">If somebody speaks in this video, add captions so people who cannot hear can follow it.</p>
              <Area
                label="Captions"
                value={cues}
                onChange={setCues}
                placeholder={'0-3 Welcome to our shop\n3-6 Open every day'}
                hint="One line per caption: start second, dash, end second, then the text."
              />
              <div>
                <Btn
                  busy={busy}
                  disabled={!cues.trim()}
                  onClick={() =>
                    run(async () => {
                      const c = parse();
                      await keep();
                      onOpen((await api<{ media: MediaItem }>('POST', `/media/${m.id}/captions`, { cues: c })).media.id);
                    }, 'Video with captions added.')
                  }
                >
                  Make a captioned copy
                </Btn>
              </div>
            </section>
          )}
        </div>
        <div className="stack">
          <Text label="Name" value={f.name} onChange={set('name')} />
          <Area
            label="Description for blind readers"
            rows={3}
            value={f.alt}
            onChange={set('alt')}
            hint="Say what the picture shows. Networks call this alt text."
          />
          <Pick
            label="May I use this?"
            value={f.rights}
            onChange={set('rights')}
            options={RIGHTS}
            hint="A post with a file marked “Not recorded yet” cannot be approved."
          />
          {f.rights !== 'unknown' && f.rights !== 'owned' && (
            <>
              <Text label="Who owns it?" value={f.rightsOwner} onChange={set('rightsOwner')} />
              <Text label="Licence or permission details" value={f.rightsNote} onChange={set('rightsNote')} />
              <Text label="Where it came from" type="url" value={f.sourceUrl} onChange={set('sourceUrl')} placeholder="https://" />
            </>
          )}
          <Text label="Category" value={f.category} onChange={set('category')} />
          <Text label="Search words" value={f.tags} onChange={set('tags')} hint="Separate them with commas." />
          <Check checked={f.aiGenerated} onChange={set('aiGenerated')}>
            Made with AI
          </Check>
          <div className="row">
            <Btn tone="main" busy={busy} onClick={() => run(save, 'Saved.').then(ok => ok && onClose())}>
              Save
            </Btn>
            <a className="btn" href={'#/create?media=' + m.id}>
              Use in a post
            </a>
            {
              <Sure
                busy={busy}
                yes="Yes, delete"
                onYes={() => void run(() => api('DELETE', '/media/' + m.id), 'Removed from the library.').then(ok => ok && onClose())}
              >
                Delete
              </Sure>
            }
          </div>
        </div>
      </div>
    </Dialog>
  );
}
function Cards({ brand, onClose }: { brand: Brand; onClose: () => void }) {
  const [text, setText] = useState(''),
    [ratio, setRatio] = useState<Ratio>('4:5'),
    { run, busy } = useAction(),
    slides = text
      .split(/\n\s*\n/)
      .map(b => b.trim().split('\n'))
      .filter(b => b[0])
      .map(([heading, ...r]) => ({ heading: heading!.slice(0, 120), text: r.join(' ').slice(0, 400) }));
  return (
    <Dialog title="Make graphics from text" onClose={onClose}>
      <p>Draws simple graphics in your brand colours. Several slides make a carousel.</p>
      <Area
        label="Slides"
        rows={9}
        value={text}
        onChange={setText}
        placeholder={'Three quick safety tips\nTakes five minutes\n\n1. Update your phone\nSettings, General, Software Update'}
        hint="First line is the heading, the lines below are the text. Leave an empty line between slides."
      />
      <Pick label="Shape" value={ratio} onChange={setRatio} options={RATIOS} />
      <div className="row">
        <Btn
          tone="main"
          busy={busy}
          disabled={!slides.length || slides.length > 10}
          onClick={() =>
            run(async () => {
              const m = await api<MediaItem[]>('POST', '/media/cards', { brandId: brand.id, slides, ratio });
              onClose();
              go('create?media=' + m.map(x => x.id).join(','));
            }, 'Graphics made and added to a new post.')
          }
        >
          Make {slides.length || ''} {slides.length === 1 ? 'graphic' : 'graphics'}
        </Btn>
        <span className="soft">{slides.length > 10 ? 'At most 10 slides.' : ''}</span>
      </div>
    </Dialog>
  );
}
function Slideshow({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [ratio, setRatio] = useState<Ratio>('9:16'),
    [s, setS] = useState('3'),
    { run, busy } = useAction();
  return (
    <Dialog title="Make a slideshow video" onClose={onClose}>
      <p>Turns {ids.length} pictures into one video without sound.</p>
      <Pick label="Shape" value={ratio} onChange={setRatio} options={RATIOS} />
      <Text label="Seconds per picture" type="number" min={1} max={10} value={s} onChange={setS} />
      <div className="row">
        <Btn
          tone="main"
          busy={busy}
          onClick={() =>
            run(() => api('POST', '/media/slideshow', { mediaIds: ids, ratio, seconds: +s }), 'Video added to your library.').then(
              ok => ok && onClose(),
            )
          }
        >
          Make the video
        </Btn>
        {busy && <span role="status">This can take a minute.</span>}
      </div>
    </Dialog>
  );
}
