import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Issue } from '../../server/posts.ts';
import { zoneLabel } from '../../server/zone.ts';

export const REPO = 'https://github.com/MST-Labs/social-media-management';
/** The page of the online guide that explains how to connect one network. */
export const guide = (network: string) => `${REPO}/blob/main/docs/CONNECTING.md#${network}`;

export class ApiError extends Error {
  status: number;
  issues: Issue[];
  constructor(m: string, status: number, issues: unknown) {
    super(m);
    this.status = status;
    this.issues = Array.isArray(issues) ? (issues as Issue[]) : [];
  }
}
async function call(url: string, init: RequestInit): Promise<any> {
  let r: Response;
  try {
    r = await fetch(url, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiError(
      'Social Media Management does not answer. Check that its window is still open on the computer, then try again.',
      0,
      null,
    );
  }
  const b = (await r.json().catch(() => null)) as any;
  if (r.status === 401 && url.startsWith('/api/v1')) dispatchEvent(new Event('signed-out'));
  if (!r.ok) throw new ApiError(b?.error ?? `Something went wrong (code ${r.status}).`, r.status, b?.issues);
  return b;
}
const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
});
export const raw = (path: string, method = 'GET', body?: unknown) => call(path, send(method, body));
export async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const r = await call('/api/v1' + path, send(method, body ?? (method === 'POST' || method === 'PATCH' ? {} : undefined)));
  if (method !== 'GET') refresh();
  return r.data;
}
export async function upload(brandId: string, file: File) {
  const f = new FormData();
  f.append('file', file);
  const r = await call('/api/v1/media/upload?brandId=' + brandId, { method: 'POST', body: f });
  refresh();
  return r;
}
export const q = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v));
  return '?' + p;
};

// Every change refreshes what is on screen.
let version = 0;
const subs = new Set<() => void>();
export function refresh() {
  version++;
  subs.forEach(f => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
export function useApi<T>(path: string | null, every = 0) {
  const v = useSyncExternalStore(subscribe, () => version),
    [s, set] = useState<{ path: string | null; data?: T; error?: string }>({ path: null }),
    seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try {
      const data = await api<T>('GET', path);
      if (n === seq.current) set({ path, data });
    } catch (e) {
      if (n === seq.current) set(o => ({ path, data: o.path === path ? o.data : undefined, error: (e as Error).message }));
    }
  }, [path]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `v` counts changes, so a change anywhere loads this again
  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [load, v]);
  useEffect(() => {
    if (!every) return;
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, every);
    return () => clearInterval(t);
  }, [load, every]);
  return { data: s.path === path ? s.data : undefined, error: s.path === path ? s.error : undefined, reload: load };
}

let toasts: { id: number; text: string; kind: 'ok' | 'bad' }[] = [];
let tid = 0;
const tsubs = new Set<() => void>();
const setToasts = (t: typeof toasts) => {
  toasts = t;
  tsubs.forEach(f => f());
};
export const dismiss = (id: number) => setToasts(toasts.filter(t => t.id !== id));
export function toast(text: string, kind: 'ok' | 'bad' = 'ok') {
  const id = ++tid;
  setToasts([...toasts.slice(-2), { id, text, kind }]);
  if (kind === 'ok' && text.length < 80) setTimeout(() => dismiss(id), 8000);
}
export const useToasts = () =>
  useSyncExternalStore(
    f => {
      tsubs.add(f);
      return () => {
        tsubs.delete(f);
      };
    },
    () => toasts,
  );
/** Runs one action at a time. Returns true when it worked; shows the reason when it did not. */
export function useAction() {
  const [busy, setBusy] = useState(false),
    on = useRef(false);
  const run = useCallback(async (f: () => Promise<unknown>, done?: string): Promise<boolean> => {
    if (on.current) return false;
    on.current = true;
    setBusy(true);
    setToasts(toasts.filter(t => t.kind === 'ok')); /* an old error is out of date once something new is tried */
    try {
      await f();
      if (done) setTimeout(() => toast(done), 80); /* after a dialog has closed, so screen readers hear it */
      return true;
    } catch (e) {
      const x = e as ApiError;
      toast([x.message, ...(x.issues ?? []).map(i => i.message)].join(' '), 'bad');
      return false;
    } finally {
      on.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}

// Address handling: #/page/id. A page with unsaved work can ask before you leave it.
let blocker = false;
export const setDirty = (d: boolean) => {
  blocker = d;
};
/** Use on a page with a form: warns before typed text is lost. */
export const useDirty = (d: boolean) =>
  useEffect(() => {
    setDirty(d);
    return () => setDirty(false);
  }, [d]);
const LOSE = 'You have changes that are not saved. Leave this page and lose them?';
/** Asks before anything that would throw away unsaved text. */
export const mayLeave = () => {
  if (blocker && !confirm(LOSE)) return false;
  blocker = false;
  return true;
};
let current = location.hash.startsWith('#setup=') ? '' : location.hash;
const hsubs = new Set<() => void>();
addEventListener('hashchange', () => {
  if (location.hash === current) return;
  if (!mayLeave()) {
    history.replaceState(null, '', current || '#/');
    return;
  }
  current = location.hash;
  hsubs.forEach(f => f());
});
addEventListener('beforeunload', e => {
  if (blocker) e.preventDefault();
});
export const go = (to: string) => {
  location.hash = '#/' + to;
};
export function useRoute() {
  const h = useSyncExternalStore(
    f => {
      hsubs.add(f);
      return () => {
        hsubs.delete(f);
      };
    },
    () => current,
  );
  const [path = '', query = ''] = h.replace(/^#\/?/, '').split('?');
  const [page = '', id = ''] = path.split('/');
  return { page: page || 'home', id, query: new URLSearchParams(query) };
}

// Dates are wall-clock text in the owner's time zone from the server. These helpers never convert time zones.
const D = (d: string) => new Date(d.slice(0, 10) + 'T12:00:00Z');
export const addDays = (d: string, n: number) => {
  const x = D(d);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
export const weekday = (d: string) => (D(d).getUTCDay() + 6) % 7;
export const monday = (d: string) => addDays(d, -weekday(d));
const fmt = (o: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...o });
  return (d: string) => f.format(D(d));
};
export const dayName = fmt({ weekday: 'short', day: 'numeric', month: 'short' }),
  longDay = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  monthName = fmt({ month: 'long', year: 'numeric' });
export const when = (local: string | null | undefined) => (local ? `${dayName(local)}, ${local.slice(11, 16)}` : 'No date');
export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export let zone = browserZone();
let clock: Intl.DateTimeFormat, wall: Intl.DateTimeFormat;
/** The time zone from the settings, not the one of this browser: a phone on a trip still shows the planned times. */
export function setZone(z: string) {
  zone = z;
  clock = new Intl.DateTimeFormat('en-GB', { timeZone: z, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  wall = new Intl.DateTimeFormat('sv-SE', { timeZone: z, dateStyle: 'short', timeStyle: 'short' });
}
setZone(zone);
export const zoneName = () => zoneLabel(zone);
/** The time now as wall-clock text, for example 2027-01-05T09:00. */
export const nowLocal = () => wall.format(new Date()).replace(' ', 'T');
/** For exact moments (values that end in Z). */
export const moment = (iso: string | null | undefined) => (iso ? clock.format(new Date(iso)) : 'never');
