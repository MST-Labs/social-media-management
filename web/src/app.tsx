import {
  BarChart3,
  Bell,
  Bot,
  Cable,
  CalendarDays,
  CheckSquare,
  CircleHelp,
  History,
  House,
  Image,
  Inbox,
  Lightbulb,
  Link,
  LogOut,
  Menu,
  PenLine,
  Repeat,
  Settings,
  SquarePen,
  Tag,
  Users,
} from 'lucide-react';
import { type FormEvent, lazy, type ReactNode, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { brandView } from '../../server/brands.ts';
import { type ApiError, go, mayLeave, raw, setZone, useApi, useRoute } from './api.ts';
import { HomePage } from './pages/home.tsx';
import { Welcome } from './pages/welcome.tsx';
import type { Overview } from './types.ts';
import { Btn, Check, Load, Note, Text, Toasts } from './ui.tsx';
export type Brand = ReturnType<typeof brandView>;
const Mark = () => <img src="/icon.svg" alt="" width={32} height={32} />;
export const Logo = () => (
  <div className="logo" style={{ padding: 0 }}>
    <Mark />
    Social Media Management
  </div>
);

const Compose = lazy(() => import('./pages/compose.tsx')),
  PostPage = lazy(() => import('./pages/post.tsx')),
  Calendar = lazy(() => import('./pages/calendar.tsx')),
  Posts = lazy(() => import('./pages/posts.tsx')),
  Media = lazy(() => import('./pages/media.tsx')),
  Ideas = lazy(() => import('./pages/ideas.tsx')),
  InboxPage = lazy(() => import('./pages/inbox.tsx')),
  Results = lazy(() => import('./pages/results.tsx')),
  Accounts = lazy(() => import('./pages/accounts.tsx')),
  BrandPage = lazy(() => import('./pages/brand.tsx')),
  Team = lazy(() => import('./pages/team.tsx')),
  Automations = lazy(() => import('./pages/automations.tsx')),
  Connect = lazy(() => import('./pages/connect.tsx')),
  Log = lazy(() => import('./pages/history.tsx')),
  SettingsPage = lazy(() => import('./pages/settings.tsx')),
  Help = lazy(() => import('./pages/help.tsx')),
  Links = lazy(() => import('./pages/links.tsx')),
  Notify = lazy(() => import('./pages/notify.tsx')),
  ImportPage = lazy(() => import('./pages/import.tsx'));

const WORK = [
  ['home', 'Home', House],
  ['create', 'Create', SquarePen],
  ['calendar', 'Calendar', CalendarDays],
  ['posts', 'Posts', CheckSquare],
  ['ideas', 'Ideas and trends', Lightbulb],
  ['media', 'Media library', Image],
  ['inbox', 'Inbox', Inbox],
  ['results', 'Results', BarChart3],
  ['links', 'Link page', Link],
] as const;
const SETUP = [
  ['accounts', 'Social accounts', Users],
  ['brand', 'Brand', Tag],
  ['team', 'AI team', Bot],
  ['automations', 'Automations', Repeat],
  ['notify', 'Notifications', Bell],
  ['connect', 'Connect AI', Cable],
  ['history', 'History', History],
  ['settings', 'Settings', Settings],
  ['help', 'Help', CircleHelp],
] as const;
const GROUP: Record<string, string> = { edit: 'create', post: 'posts', import: 'posts' };

export function App() {
  const [s, set] = useState<{ setup: boolean; signedIn: boolean } | null>(null),
    [error, setError] = useState('');
  const check = () =>
    raw('/api/session').then(
      r => {
        if (r.timezone) setZone(r.timezone);
        set(r);
        setError('');
      },
      e => setError(e.message),
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: only once, when the page opens
  useEffect(() => {
    void check();
    const out = () => set({ setup: false, signedIn: false });
    addEventListener('signed-out', out);
    return () => removeEventListener('signed-out', out);
  }, []);
  if (error && !s)
    return (
      <main className="gate">
        <div className="stack">
          <h1>Social Media Management is not running</h1>
          <p>{error}</p>
          <div>
            <Btn tone="main" onClick={check}>
              Try again
            </Btn>
          </div>
        </div>
      </main>
    );
  if (!s)
    return (
      <main className="gate">
        <p role="status">Opening Social Media Management</p>
      </main>
    );
  return s.signedIn ? (
    <Workspace />
  ) : (
    <>
      <Gate setup={s.setup} done={check} />
      <Toasts />
    </>
  );
}
function Gate({ setup, done }: { setup: boolean; done: () => void }) {
  const [code, setCode] = useState(() => /^#setup=([\w-]+)$/.exec(location.hash)?.[1] ?? ''),
    [given] = useState(!!code),
    [p, setP] = useState(''),
    [again, setAgain] = useState(''),
    [show, setShow] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (setup && p.length < 12) return setError('Use at least 12 characters. Three or four random words work well.');
    if (setup && p !== again) return setError('The two passwords are not the same.');
    setBusy(true);
    try {
      await raw(setup ? '/api/setup' : '/api/login', 'POST', { password: p, ...(setup ? { code } : {}) });
      if (setup) history.replaceState(null, '', '#/home');
      done();
    } catch (x) {
      setError((x as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="gate">
      <form className="stack" onSubmit={submit}>
        <Logo />
        <h1>{setup ? 'Choose your password' : 'Sign in'}</h1>
        {setup && (
          <p className="soft">
            This protects your posts and connected accounts. It is stored only on this computer, and nobody can recover it for you, so write
            it down in a safe place.
          </p>
        )}
        {setup && !given && (
          <Text
            label="Setup code"
            required
            autoComplete="off"
            value={code}
            onChange={setCode}
            hint="It is in the window where you started the app. It proves that this is your computer."
          />
        )}
        <input type="text" name="username" autoComplete="username" value="owner" readOnly hidden />
        <Text
          label="Password"
          type={show ? 'text' : 'password'}
          autoComplete={setup ? 'new-password' : 'current-password'}
          autoFocus={!setup || given}
          required
          value={p}
          onChange={setP}
          hint={setup ? 'At least 12 characters.' : undefined}
        />
        {setup && (
          <Text
            label="Type it again"
            type={show ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={again}
            onChange={setAgain}
          />
        )}
        <Check checked={show} onChange={setShow}>
          Show the password
        </Check>
        <div role="alert">{error && <Note kind="bad">{error}</Note>}</div>
        <Btn type="submit" tone="main" busy={busy}>
          {setup ? 'Save and continue' : 'Sign in'}
        </Btn>
      </form>
    </main>
  );
}
function Workspace() {
  const brands = useApi<Brand[]>('/brands'),
    [chosen, choose] = useState(() => localStorage.getItem('brand') ?? '');
  return (
    <Load from={brands}>
      {b => {
        if (!b.length) return <Welcome />;
        const brand = b.find(x => x.id === chosen) ?? b[0]!;
        return (
          <Shell
            key={brand.id}
            brand={brand}
            brands={b}
            choose={id => {
              if (!mayLeave()) return;
              localStorage.setItem('brand', id);
              choose(id);
              if (location.hash.length > 2) go('home');
            }}
          />
        );
      }}
    </Load>
  );
}
function Shell({ brand, brands, choose }: { brand: Brand; brands: Brand[]; choose: (id: string) => void }) {
  const r = useRoute(),
    o = useApi<Overview>('/overview?brandId=' + brand.id, 15_000),
    main = useRef<HTMLElement>(null),
    first = useRef(true),
    on = GROUP[r.page] ?? r.page;
  const label = [...WORK, ...SETUP].find(x => x[0] === on)?.[1] ?? 'Menu';
  // biome-ignore lint/correctness/useExhaustiveDependencies: another post on the same page is also a new page
  useEffect(() => {
    document.title = `${label} | Social Media Management`;
    if (first.current) {
      first.current = false;
      return;
    }
    scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [r.page, r.id, label]);
  const badge: Record<string, number> = {
    posts: o.data ? o.data.counts.inReview + o.data.counts.needsCheck : 0,
    inbox: o.data?.newMessages ?? 0,
  };
  const pickId = useId(),
    brandPick = (k: string) => (
      <>
        <label className="sr" htmlFor={pickId + k}>
          Brand
        </label>
        <select
          id={pickId + k}
          className="in"
          value={brand.id}
          onChange={e => choose(e.target.value)}
          aria-description="Choosing another brand opens its home page"
        >
          {brands.map(b => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </>
    );
  const links = (l: typeof WORK | typeof SETUP) => (
    <ul className="nav">
      {l.map(([k, t, I]) => (
        <li key={k}>
          <a href={'#/' + k} aria-current={on === k ? 'page' : undefined}>
            <I size={19} aria-hidden />
            {t}
            {badge[k] ? (
              <span className="count">
                {badge[k]}
                <span className="sr"> waiting</span>
              </span>
            ) : null}
          </a>
        </li>
      ))}
    </ul>
  );
  const out = (
    <Btn
      tone="plain"
      icon={<LogOut size={18} aria-hidden />}
      onClick={async () => {
        if (!mayLeave()) return;
        await raw('/api/logout', 'POST').catch(() => {});
        location.reload();
      }}
    >
      Sign out
    </Btn>
  );
  const pages: Record<string, () => ReactNode> = {
    home: () => <HomePage brand={brand} o={o} />,
    create: () => <Compose key={r.query.toString()} brand={brand} />,
    edit: () => <Compose key={r.id} brand={brand} id={r.id} />,
    post: () => <PostPage key={r.id} id={r.id} />,
    calendar: () => <Calendar brand={brand} />,
    posts: () => <Posts brand={brand} />,
    media: () => <Media brand={brand} />,
    ideas: () => <Ideas brand={brand} />,
    inbox: () => <InboxPage brand={brand} />,
    results: () => <Results brand={brand} />,
    accounts: () => <Accounts brand={brand} />,
    brand: () => <BrandPage brand={brand} />,
    team: () => <Team brand={brand} />,
    automations: () => <Automations brand={brand} />,
    connect: () => <Connect brand={brand} />,
    history: () => <Log brand={brand} />,
    settings: () => <SettingsPage />,
    help: () => <Help />,
    links: () => <Links brand={brand} />,
    notify: () => <Notify brand={brand} />,
    import: () => <ImportPage brand={brand} />,
    menu: () => (
      <div className="stack">
        <h1>Menu</h1>
        {brandPick('m')}
        <nav aria-label="All pages" className="stack">
          {links(WORK)}
          {links(SETUP)}
        </nav>
        <div>{out}</div>
      </div>
    ),
  };
  return (
    <>
      <a
        className="skip"
        href="#main"
        onClick={e => {
          e.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to the page
      </a>
      <div className="shell">
        <div className="side">
          <a className="logo" href="#/home">
            <Mark />
            Social Media Management
          </a>
          {brandPick('s')}
          <nav aria-label="Main">
            <h2>Work</h2>
            {links(WORK)}
          </nav>
          <nav aria-label="Set up">
            <h2>Set up</h2>
            {links(SETUP)}
          </nav>
          {out}
        </div>
        <main className="main" id="main" ref={main} tabIndex={-1}>
          <Suspense fallback={<p role="status">Loading</p>}>
            {(
              pages[r.page] ??
              (() => (
                <Note kind="warn">
                  That page does not exist. <a href="#/home">Go to Home</a>
                </Note>
              ))
            )()}
          </Suspense>
        </main>
      </div>
      <nav className="tabs-bottom" aria-label="Main, phone">
        {(
          [
            ['home', 'Home', House],
            ['calendar', 'Calendar', CalendarDays],
            ['create', 'Create', PenLine],
            ['posts', 'Posts', CheckSquare],
            ['menu', 'Menu', Menu],
          ] as const
        ).map(([k, t, I]) => (
          <a
            key={k}
            href={'#/' + k}
            aria-current={on === k || (k === 'menu' && !['home', 'calendar', 'create', 'posts'].includes(on)) ? 'page' : undefined}
          >
            <I size={22} aria-hidden />
            {t}
            {badge[k] ? (
              <span className="count">
                {badge[k]}
                <span className="sr"> waiting</span>
              </span>
            ) : null}
          </a>
        ))}
      </nav>
      <Toasts />
    </>
  );
}
