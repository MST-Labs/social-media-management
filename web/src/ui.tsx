import { AlertTriangle, CheckCircle2, CircleDashed, Clock, Image as ImageIcon, Info, LoaderCircle, Play, X, XCircle } from 'lucide-react';
import { type ComponentProps, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { CATALOG } from '../../server/networks/catalog.ts';
import type { Issue, PostView } from '../../server/posts.ts';
import { dismiss, useToasts } from './api.ts';

export const net = (n: string) => CATALOG.find(e => e.network === n)!;
type Tone = 'ok' | 'warn' | 'bad' | 'info' | '';
export const STATUS: Record<string, { text: string; tone: Tone; help: string }> = {
  draft: { text: 'Draft', tone: '', help: 'Only you can see it.' },
  in_review: { text: 'Waiting for approval', tone: 'warn', help: 'Ready for you to check.' },
  approved: { text: 'Approved', tone: 'info', help: 'Checked by you, but it has no date yet.' },
  scheduled: { text: 'Scheduled', tone: 'info', help: 'It goes out at the planned time.' },
  publishing: { text: 'Publishing', tone: 'info', help: 'Being sent right now.' },
  published: { text: 'Published', tone: 'ok', help: 'The network accepted it.' },
  partly_published: { text: 'Partly published', tone: 'warn', help: 'Some accounts worked and some did not.' },
  needs_check: { text: 'Needs your check', tone: 'warn', help: 'The network did not answer clearly. Look at your account, then decide.' },
  closed: { text: 'Closed, not sent', tone: '', help: 'You decided not to send it.' },
  failed: { text: 'Failed', tone: 'bad', help: 'It was not published.' },
  missed: { text: 'Missed', tone: 'warn', help: 'The app was off at the planned time, so it was held back.' },
  unknown: { text: 'Checking', tone: 'warn', help: 'The app is asking the network whether the post arrived.' },
};
const ICON = { ok: CheckCircle2, warn: AlertTriangle, bad: XCircle, info: Clock, '': CircleDashed };
/** A practice run never shows as "Published". */
const PRACTICE = { text: 'Practice finished', tone: 'info' as Tone, help: 'This was a practice run. Nothing was sent to a real network.' };
export const statusOf = (s: string, sim?: boolean) => (sim && s === 'published' ? PRACTICE : STATUS[s]);
export function Status({ s, sim }: { s: string; sim?: boolean }) {
  const x = statusOf(s, sim) ?? { text: s, tone: '' as Tone, help: '' },
    I = ICON[x.tone];
  return (
    <span className={'tag ' + x.tone} title={x.help}>
      <I size={14} aria-hidden />
      {x.text}
    </span>
  );
}
export const Simulated = () => (
  <span className="tag sim" title="This is a practice account. Nothing is sent to the real network.">
    Practice only
  </span>
);

export function Btn({
  busy,
  tone: t,
  icon,
  children,
  className = '',
  ...p
}: ComponentProps<'button'> & { busy?: boolean; tone?: 'main' | 'danger' | 'plain'; icon?: ReactNode }) {
  return (
    <button
      type="button"
      {...p}
      aria-disabled={busy || undefined}
      onClick={busy ? e => e.preventDefault() : p.onClick}
      className={`btn ${t === 'main' ? 'main-btn' : (t ?? '')} ${className}`}
    >
      {busy ? <LoaderCircle size={18} className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}
/** A button that asks once more. The keyboard position follows the question and comes back. */
export function Sure({
  children,
  yes,
  no = 'Keep it',
  busy,
  tone = 'danger',
  onYes,
}: {
  children: ReactNode;
  yes: ReactNode;
  no?: string;
  busy?: boolean;
  tone?: 'main' | 'danger';
  onYes: () => void;
}) {
  const [s, set] = useState<'' | 'ask' | 'back'>('');
  return s === 'ask' ? (
    <>
      <Btn autoFocus onClick={() => set('back')}>
        {no}
      </Btn>
      <Btn tone={tone} busy={busy} onClick={onYes}>
        {yes}
      </Btn>
    </>
  ) : (
    <Btn tone={tone === 'danger' ? 'danger' : undefined} autoFocus={s === 'back'} onClick={() => set('ask')}>
      {children}
    </Btn>
  );
}
/** A heading that takes the keyboard position when it appears. */
export function NewHeading({ children }: { children: ReactNode }) {
  const r = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    r.current?.focus({ preventScroll: true });
  }, []);
  return (
    <h2 ref={r} tabIndex={-1}>
      {children}
    </h2>
  );
}
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: (p: { id: string; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, ...(hint ? { 'aria-describedby': id + 'h' } : {}) })}
      {hint && <small id={id + 'h'}>{hint}</small>}
    </div>
  );
}
export const Text = ({
  label,
  hint,
  value,
  onChange,
  ...p
}: Omit<ComponentProps<'input'>, 'onChange'> & { label: string; hint?: ReactNode; value: string; onChange: (v: string) => void }) => (
  <Field label={label} hint={hint}>
    {f => <input className="in" {...p} {...f} value={value} onChange={e => onChange(e.target.value)} />}
  </Field>
);
export const Area = ({
  label,
  hint,
  value,
  onChange,
  ...p
}: Omit<ComponentProps<'textarea'>, 'onChange'> & { label: string; hint?: ReactNode; value: string; onChange: (v: string) => void }) => (
  <Field label={label} hint={hint}>
    {f => <textarea className="in" {...p} {...f} value={value} onChange={e => onChange(e.target.value)} />}
  </Field>
);
export const Pick = <T extends string>({
  label,
  hint,
  value,
  onChange,
  options,
}: {
  label: string;
  hint?: ReactNode;
  value: T;
  onChange: (v: T) => void;
  options: readonly (readonly [T, string])[];
}) => (
  <Field label={label} hint={hint}>
    {f => (
      <select className="in" {...f} value={value} onChange={e => onChange(e.target.value as T)}>
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    )}
  </Field>
);
export const Check = ({
  checked,
  onChange,
  children,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) => (
  <label className="check">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
    <span>
      {children}
      {hint && (
        <small className="hint" style={{ display: 'block' }}>
          {hint}
        </small>
      )}
    </span>
  </label>
);
export const Seg = <T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: readonly (readonly [T, string])[];
}) => (
  <div className="seg" role="group" aria-label={label}>
    {options.map(([v, t]) => (
      <button type="button" key={v} aria-pressed={v === value} onClick={() => onChange(v)}>
        {t}
      </button>
    ))}
  </div>
);

const NI = { ok: CheckCircle2, warn: AlertTriangle, bad: XCircle, info: Info };
export const Note = ({
  kind = 'info',
  children,
  action,
}: {
  kind?: 'ok' | 'warn' | 'bad' | 'info';
  children: ReactNode;
  action?: ReactNode;
}) => {
  const I = NI[kind];
  return (
    <div className={'note ' + kind}>
      <I size={20} aria-hidden />
      <div className="grow">{children}</div>
      {action}
    </div>
  );
};
export const Head = ({ title, about, children }: { title: string; about?: ReactNode; children?: ReactNode }) => (
  <header className="head">
    <div>
      <h1>{title}</h1>
      {about && <p>{about}</p>}
    </div>
    {children && <div className="row actions">{children}</div>}
  </header>
);
export const Empty = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="empty">
    <p>{children}</p>
    {action}
  </div>
);
export function Load<T>({ from, children }: { from: { data?: T; error?: string; reload: () => void }; children: (d: T) => ReactNode }) {
  if (from.data === undefined)
    return from.error ? (
      <div role="alert">
        <Note kind="bad" action={<Btn onClick={from.reload}>Try again</Btn>}>
          {from.error}
        </Note>
      </div>
    ) : (
      <p className="row soft" role="status">
        <LoaderCircle size={18} className="spin" aria-hidden />
        Loading
      </p>
    );
  return (
    <>
      {from.error && (
        <Note kind="warn" action={<Btn onClick={from.reload}>Try again</Btn>}>
          This may be out of date. {from.error}
        </Note>
      )}
      {children(from.data)}
    </>
  );
}
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    const d = ref.current!,
      from = document.activeElement as HTMLElement | null;
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('[data-first]')?.focus(); // showModal() would choose the Close button
    return () => {
      d.close();
      (from?.isConnected && from !== document.body ? from : document.getElementById('main'))?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      aria-labelledby={id}
      onCancel={e => {
        if (e.target !== ref.current) return;
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dlg-head">
        <h2 id={id}>{title}</h2>
        <button type="button" className="btn icon plain" aria-label="Close" onClick={onClose}>
          <X size={20} aria-hidden />
        </button>
      </div>
      <div className="dlg-body stack">{children}</div>
      <Toasts />
    </dialog>
  );
}
export function Toasts() {
  const t = useToasts();
  return (
    <div className="toasts">
      <div role="status" className="stack tight">
        {t
          .filter(x => x.kind === 'ok')
          .map(x => (
            <T key={x.id} {...x} />
          ))}
      </div>
      <div role="alert" className="stack tight">
        {t
          .filter(x => x.kind === 'bad')
          .map(x => (
            <T key={x.id} {...x} />
          ))}
      </div>
    </div>
  );
}
const T = ({ id, text, kind }: { id: number; text: string; kind: 'ok' | 'bad' }) => (
  <Note
    kind={kind}
    action={
      <button type="button" className="btn icon plain" aria-label="Close message" onClick={() => dismiss(id)}>
        <X size={18} aria-hidden />
      </button>
    }
  >
    {text}
  </Note>
);

export const Issues = ({ issues }: { issues: Issue[] }) =>
  issues.length ? (
    <ul className="list">
      {[...issues]
        .sort((a, b) => a.level.localeCompare(b.level))
        .map((i, n) => (
          <li key={n} className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
            <span className={'tag ' + (i.level === 'error' ? 'bad' : 'warn')}>{i.level === 'error' ? 'Must fix' : 'Check'}</span>
            <span>{i.message}</span>
          </li>
        ))}
    </ul>
  ) : (
    <Note kind="ok">All checks passed: rights, length, forbidden words, and the file types and sizes this app knows.</Note>
  );

export interface Shot {
  id: string;
  name: string;
  kind: string;
  alt: string;
  width: number;
  height: number;
}
export function Preview({
  network,
  handle,
  text,
  media,
  title,
  simulated,
}: {
  network: string;
  handle: string;
  text: string;
  media: Shot[];
  title?: string;
  simulated?: boolean;
}) {
  const e = net(network);
  return (
    <figure className="preview" aria-label={`Preview for ${e.label}`}>
      <header>
        <span className="avatar" aria-hidden>
          {handle.replace(/^@/, '')[0]?.toUpperCase()}
        </span>
        <div className="grow">
          <b className="clip" style={{ display: 'block' }}>
            {handle}
          </b>
          <span className="soft small">{e.label}</span>
        </div>
        {simulated && <Simulated />}
      </header>
      {e.needsTitle && title && (
        <p className="wrap" style={{ paddingBottom: 6 }}>
          <b>{title}</b>
        </p>
      )}
      <div className="wrap">{text || <span className="soft">Your text appears here.</span>}</div>
      {media.length > 0 && (
        <div
          className="shots"
          tabIndex={media.length > 1 ? 0 : undefined}
          role={media.length > 1 ? 'region' : undefined}
          aria-label={media.length > 1 ? 'Pictures, scroll sideways' : undefined}
        >
          {media.map(m =>
            m.kind === 'video' ? (
              <video
                key={m.id}
                width={m.width}
                height={m.height}
                src={'/media/' + m.id}
                controls
                preload="metadata"
                aria-label={m.alt || m.name}
              />
            ) : (
              <img key={m.id} width={m.width} height={m.height} src={'/media/' + m.id} alt={m.alt || m.name} loading="lazy" />
            ),
          )}
        </div>
      )}
      {media.length > 1 && (
        <figcaption className="soft small" style={{ padding: '6px 14px 10px' }}>
          {media.length} files. Scroll sideways to see all.
        </figcaption>
      )}
    </figure>
  );
}
export const Thumb = ({ m, className = 'thumb' }: { m?: { id: string; kind: string } | null; className?: string }) =>
  !m ? (
    <span className={className} aria-hidden>
      <ImageIcon size={20} />
    </span>
  ) : m.kind === 'video' ? (
    <span className={className} aria-hidden>
      <img src={`/media/${m.id}?thumb=1`} alt="" loading="lazy" />
      <Play size={22} style={{ position: 'absolute', inset: 0, margin: 'auto', filter: 'drop-shadow(0 0 3px #000)' }} />
    </span>
  ) : (
    <img className={className} src={`/media/${m.id}?thumb=1`} alt="" loading="lazy" />
  );
export const name = (p: { title: string; body: string }) => p.title || p.body.split('\n')[0]!.slice(0, 80) || 'Untitled post';
export const nets = (p: PostView) => [...new Set(p.targets.map(t => net(t.network).label))].join(', ') || 'No account chosen';
export const allSim = (p: PostView) => p.targets.length > 0 && p.targets.every(t => t.mode === 'simulated');
export const tone = (p: PostView) => statusOf(p.status, allSim(p))?.tone ?? '';
export const list = (s: string) =>
  s
    .split(/[,\n]/)
    .map(x => x.trim())
    .filter(Boolean);
export const copyText = async (t: string) => {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    return false;
  }
};
