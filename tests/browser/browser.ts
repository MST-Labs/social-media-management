// Drives a real Chrome, Edge or Chromium through its own debugging connection. No extra package is needed.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const PLACES = [
  process.env.CHROME_BIN,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

export async function openBrowser() {
  const bin = PLACES.find(p => p && existsSync(p));
  if (!bin) throw new Error('No Chrome, Edge or Chromium was found. Set CHROME_BIN to its full path.');
  const profile = mkdtempSync(join(tmpdir(), 'smm-browser-'));
  const flags = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars'];
  if (process.env.CI) flags.push('--no-sandbox'); // the rented test computers do not allow Chrome's own sandbox
  const chrome = spawn(bin, [...flags, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise<string>((ok, no) => {
    let log = '';
    const t = setTimeout(() => no(new Error('The browser did not start. ' + log.slice(-500))), 20_000);
    chrome.stderr.on('data', d => {
      log += d;
      const m = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(log);
      if (m) {
        clearTimeout(t);
        ok(m[1]!);
      }
    });
  });
  const tab = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as {
    webSocketDebuggerUrl: string;
  };
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = no;
  });
  const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  const problems: string[] = [];
  let n = 0;
  ws.onmessage = e => {
    const m = JSON.parse(String(e.data));
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.no(new Error(m.error.message));
      else w?.ok(m.result);
    } else if (m.method === 'Runtime.exceptionThrown')
      problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error')
      problems.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
  };
  const send = (method: string, params: object = {}) =>
    new Promise<any>((ok, no) => {
      waiting.set(++n, { ok, no });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  for (const d of ['Page', 'Runtime', 'Log']) await send(d + '.enable');
  const run = async <T>(code: string): Promise<T> => {
    const r = await send('Runtime.evaluate', { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value as T;
  };
  /** Waits until the code gives something true. */
  const until = async (code: string, what: string) => {
    for (let i = 0; i < 100; i++) {
      if (await run<boolean>(`return !!(${code})`)) return;
      await sleep(100);
    }
    throw new Error(`Waited 10 seconds for: ${what}\nOn the page: ${(await run<string>('return document.body.innerText')).slice(0, 1500)}`);
  };
  const named = (t: string) =>
    `[...document.querySelectorAll('button, a, label')].filter(x => x.offsetParent && !x.disabled).find(x => (x.getAttribute('aria-label') ?? x.innerText).trim().startsWith(${JSON.stringify(t)}))`;
  return {
    problems,
    run,
    until,
    send,
    go: async (url: string) => {
      await send('Page.navigate', { url });
    },
    sees: (t: string) => until(`document.body.innerText.includes(${JSON.stringify(t)})`, `the text "${t}"`),
    click: async (t: string) => {
      await until(named(t), `something to click called "${t}"`);
      await run(`${named(t)}.click()`);
    },
    /** Types for real, so that the page gets the same events as from a person. */
    fill: async (label: string, text: string) => {
      const box = `[...document.querySelectorAll('label')].find(x => x.innerText.trim().startsWith(${JSON.stringify(label)}))?.control`;
      await until(box, `a field called "${label}"`);
      await run(`const b = ${box}; b.focus(); b.select?.();`);
      await send('Input.insertText', { text });
    },
    size: (width: number, height: number) =>
      send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 }),
    scheme: (value: 'light' | 'dark') => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }),
    picture: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
    close: async () => {
      await send('Browser.close').catch(() => undefined);
      ws.close();
      await Promise.race([new Promise(r => chrome.once('exit', r)), sleep(5000)]);
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}
