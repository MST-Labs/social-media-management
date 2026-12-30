import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { type DragEvent, useState } from 'react';
import { addDays, dayName, go, longDay, monday, monthName, nowLocal, useAction, useApi, when, zoneName } from '../api.ts';
import type { Brand } from '../app.tsx';
import { SlotsDialog } from '../slots.tsx';
import type { Post } from '../types.ts';
import { allSim, Btn, Dialog, Head, Load, name, nets, Seg, Simulated, Status, statusOf, tone } from '../ui.tsx';
import { ApproveDialog, canMove, MoveDialog, movePost } from './post.tsx';

type View = 'month' | 'week' | 'day';
const at = (p: Post) => (p.scheduledLocal ?? p.plannedLocal)!;
export default function CalendarPage({ brand }: { brand: Brand }) {
  const now = nowLocal(),
    [view, setView] = useState<View>(() => (localStorage.getItem('calendar') as View) || 'month'),
    [day, setDay] = useState(now.slice(0, 10)),
    [over, setOver] = useState(''),
    [sel, setSel] = useState<Post | null>(null),
    [dlg, setDlg] = useState<'' | 'move' | 'approve'>(''),
    [to, setTo] = useState(''),
    [slots, setSlots] = useState(false),
    { run } = useAction();
  const first = view === 'month' ? monday(day.slice(0, 8) + '01') : view === 'week' ? monday(day) : day,
    count = view === 'month' ? 42 : view === 'week' ? 7 : 1,
    days = Array.from({ length: count }, (_, i) => addDays(first, i));
  const posts = useApi<Post[]>(`/calendar?brandId=${brand.id}&from=${first}T00:00&to=${addDays(first, count)}T00:00`, 30_000);
  const step = (n: number) => setDay(view === 'month' ? addMonth(day, n) : addDays(day, view === 'week' ? 7 * n : n));
  const drop = (key: string, to: (p: Post) => string) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver(''),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver('');
      const p = posts.data?.find(x => x.id === e.dataTransfer.getData('text/plain'));
      if (!p || !canMove(p) || (to(p) === at(p) && p.status !== 'approved')) return;
      if (p.status === 'approved') {
        setTo(to(p));
        setSel(p);
        setDlg('move');
        return;
      } /* it had no publishing time yet, so ask first */
      void run(() => movePost(p, to(p)), `Moved to ${when(to(p))}.`);
    },
  });
  const chip = (p: Post) => (
    <button
      key={p.id}
      type="button"
      className={'chip ' + tone(p)}
      draggable={canMove(p)}
      onDragStart={e => {
        e.dataTransfer.setData('text/plain', p.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={() => setSel(p)}
    >
      <span className="clip" style={{ display: 'block' }}>
        <b>{at(p).slice(11)}</b> {name(p)}
      </span>
      <span className="clip" style={{ display: 'block' }}>
        {statusOf(p.status, allSim(p))?.text}
        {allSim(p) && p.status !== 'published' ? ' (practice)' : ''}
      </span>
    </button>
  );
  const title = view === 'month' ? monthName(day) : view === 'week' ? `${dayName(first)} to ${dayName(days[6]!)}` : longDay(day);
  return (
    <div className="stack">
      <Head title="Calendar" about={`Drag a post to another day, or open it to change the date. Times are ${zoneName()}.`}>
        <Btn onClick={() => setSlots(true)}>Posting times</Btn>
        <Seg
          label="Calendar view"
          value={view}
          onChange={v => {
            setView(v);
            localStorage.setItem('calendar', v);
          }}
          options={[
            ['day', 'Day'],
            ['week', 'Week'],
            ['month', 'Month'],
          ]}
        />
      </Head>
      <div className="row">
        <Btn className="icon" aria-label="Earlier" onClick={() => step(-1)}>
          <ChevronLeft size={20} aria-hidden />
        </Btn>
        <Btn className="icon" aria-label="Later" onClick={() => step(1)}>
          <ChevronRight size={20} aria-hidden />
        </Btn>
        <Btn onClick={() => setDay(now.slice(0, 10))}>Today</Btn>
        <h2 aria-live="polite">{title}</h2>
      </div>
      <Load from={posts}>
        {all =>
          view === 'day' ? (
            <div className="panel" style={{ padding: 0 }}>
              {Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0')).map(h => {
                const l = all.filter(p => at(p).slice(11, 13) === h);
                return (
                  <div key={h} className={'slot' + (over === h ? ' over' : '')} {...drop(h, p => `${day}T${h}:${at(p).slice(14, 16)}`)}>
                    <span className="num soft">{h}:00</span>
                    <div>{l.map(chip)}</div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={'cal ' + view}>
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => (
                <div key={x} className="dow" aria-hidden>
                  {x}
                </div>
              ))}
              {days.map(d => {
                const l = all.filter(p => at(p).startsWith(d)),
                  out = view === 'month' && d.slice(0, 7) !== day.slice(0, 7);
                return (
                  <div
                    key={d}
                    role="group"
                    aria-label={longDay(d)}
                    aria-current={d === now.slice(0, 10) ? 'date' : undefined}
                    className={`cell${out ? ' out' : ''}${d === now.slice(0, 10) ? ' today' : ''}${!l.length && view === 'month' && d !== now.slice(0, 10) ? ' quiet' : ''}${over === d ? ' over' : ''}`}
                    {...drop(d, p => d + at(p).slice(10))}
                  >
                    <header>
                      <b>
                        <span aria-hidden>
                          <span className="wd">{dayName(d).slice(0, 3)} </span>
                          {+d.slice(8)}
                        </span>
                      </b>
                      <button
                        type="button"
                        className="btn icon plain add"
                        aria-label={`Plan a post on ${longDay(d)}`}
                        onClick={() => go(`create?at=${d}T09:00`)}
                      >
                        <Plus size={16} aria-hidden />
                      </button>
                    </header>
                    {l.map(chip)}
                  </div>
                );
              })}
            </div>
          )
        }
      </Load>
      {posts.data?.length === 0 && (
        <p className="soft">
          Nothing is planned in this period. <a href={`#/create?at=${day}T09:00`}>Plan a post</a>
        </p>
      )}
      {slots && <SlotsDialog brand={brand} onClose={() => setSlots(false)} />}
      {sel && !dlg && (
        <Dialog title={name(sel)} onClose={() => setSel(null)}>
          <div className="row">
            <Status s={sel.status} sim={allSim(sel)} />
            {allSim(sel) && <Simulated />}
            <span>{when(at(sel))}</span>
          </div>
          <p className="soft">{nets(sel)}</p>
          <p className="wrap">
            {sel.body.slice(0, 400)}
            {sel.body.length > 400 ? '…' : ''}
          </p>
          <div className="row">
            {['draft', 'in_review'].includes(sel.status) && (
              <Btn tone="main" onClick={() => setDlg('approve')}>
                Review and approve
              </Btn>
            )}
            {canMove(sel) && <Btn onClick={() => setDlg('move')}>Change the date</Btn>}
            <a className="btn" href={'#/post/' + sel.id}>
              Open
            </a>
          </div>
        </Dialog>
      )}
      {sel && dlg === 'move' && (
        <MoveDialog
          post={sel}
          start={to}
          onClose={() => {
            setTo('');
            setDlg('');
            setSel(null);
          }}
        />
      )}
      {sel && dlg === 'approve' && (
        <ApproveDialog
          post={sel}
          onClose={() => {
            setDlg('');
            setSel(null);
          }}
          onDone={() => {}}
        />
      )}
    </div>
  );
}
const addMonth = (d: string, n: number) => {
  const m = +d.slice(0, 4) * 12 + +d.slice(5, 7) - 1 + n;
  return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-01`;
};
