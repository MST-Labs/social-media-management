// The way of a new user, in a real browser with an empty installation: npm run test:browser
// Uses only practice accounts. With --pictures it also makes the pictures for the documentation, from the demo data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { openBrowser } from './browser.ts';

const pictures = process.argv.includes('--pictures');
const root = join(import.meta.dirname, '..', '..');
const home = mkdtempSync(join(tmpdir(), 'smm-journey-'));
const PORT = '4828';
const PASSWORD = 'only-for-testing-123';
const env = {
  ...process.env,
  PORT,
  SMM_DATA: pictures ? join(root, 'test-output', 'demo', 'data') : join(home, 'data'),
  SMM_TZ: 'Europe/London',
  SMM_OPEN: '0',
};
const app = spawn(process.execPath, [join(root, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
let failed = false;
const b = await openBrowser();
try {
  const address = await new Promise<string>((ok, no) => {
    let log = '';
    app.stdout.on('data', d => {
      log += d;
      const m = /in your browser:\s+(\S+)/.exec(log);
      if (m) ok(m[1]!);
    });
    app.once('exit', code => no(new Error(`The app stopped with code ${code}. ${log}`)));
  });
  await b.size(1280, 900);
  await b.scheme('light');
  await b.go(address);

  if (pictures) {
    await b.fill('Password', PASSWORD);
    await b.click('Sign in');
    await b.sees('Next to go out');
  } else {
    await b.sees('Choose your password');
    await b.fill('Password', PASSWORD);
    await b.fill('Type it again', PASSWORD);
    await b.click('Save and continue');
    await b.sees('What do you want to post for?');
    assert.ok(!(await b.run<string>('return location.href')).includes('setup='), 'the setup code stays out of the address after use');
    await b.fill('Name of your brand', 'Journey Test');
    await b.click('Next');
    await b.sees('Practise before you publish');
    await b.click('Mastodon');
    await b.click('Next');
    await b.sees('Real publishing is off');
    await b.click('Finish');
    await b.sees('Get started');
    console.log('ok  first start, password and setup');

    await b.click('Write a post');
    await b.fill('Text', 'Hello from the browser test.');
    await b.click('Save this text for reuse');
    await b.sees('Start from a saved text');
    await b.run(`const s = [...document.querySelectorAll('label')].find(x => x.innerText.startsWith('Start from')).control;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, s.options[1].value);
      s.dispatchEvent(new Event('change', { bubbles: true }));`);
    await b.click('Add');
    await b.until(`document.querySelector('textarea').value.split('browser test.').length === 3`, 'the saved text added once');
    await b.click('Bluesky');
    await b.click('Check and approve');
    await b.click('Approve without a date');
    await b.sees('Pick a date');
    const post = await b.run<{ status: string }>(
      `const api = async p => (await (await fetch('/api/v1' + p)).json()).data; const brand = (await api('/brands'))[0].id; const posts = await api('/posts?brandId=' + brand); return posts[0]`,
    );
    assert.equal(post.status, 'approved');
    console.log('ok  write, check and approve a post');
  }

  const PAGES =
    'home create calendar posts ideas media inbox results links accounts brand team automations notify connect history settings help import'.split(
      ' ',
    );
  for (const [w, h] of [
    [1280, 900],
    [768, 1024],
    [375, 812],
    [320, 640],
  ] as const) {
    await b.size(w, h);
    for (const page of PAGES) {
      await b.run(`location.hash = '#/${page}'`);
      await b.until(`document.querySelector('main h1') && !document.querySelector('main [aria-busy=true]')`, `the page ${page}`);
      const text = await b.run<string>(`return document.querySelector('main').innerText`);
      assert.ok(
        !/undefined|NaN|\[object/.test(text),
        `${page} shows a technical word: ${/.{20}(undefined|NaN|\[object).{20}/s.exec(text)?.[0]}`,
      );
      const wide = await b.run<number>('return document.documentElement.scrollWidth - innerWidth');
      assert.ok(wide <= 0, `${page} is ${wide} pixels too wide at ${w}`);
    }
    console.log(`ok  ${PAGES.length} pages at ${w} x ${h}`);
  }

  if (pictures) {
    const out = join(root, 'docs', 'images');
    mkdirSync(out, { recursive: true });
    const shot = async (name: string, page: string, wait: string, w = 1280, h = 860) => {
      await b.size(w, h);
      await b.run(`location.hash = '#/${page}'`);
      await b.sees(wait);
      await b.run(
        'scrollTo(0, 0); document.activeElement?.blur(); await Promise.all([...document.images].map(i => i.decode().catch(() => 0))); await new Promise(r => setTimeout(r, 600))',
      );
      await sharp(await b.picture())
        .png({ palette: true, compressionLevel: 9 })
        .toFile(join(out, name + '.png'));
    };
    const first = await b.run<string>(
      `const api = async p => (await (await fetch('/api/v1' + p)).json()).data; const brand = (await api('/brands'))[0].id; const posts = await api('/posts?brandId=' + brand); return posts.find(p => p.title.startsWith('Pear')).id`,
    );
    await shot('home', 'home', 'Next to go out');
    await shot('calendar', 'calendar', 'Calendar');
    await shot('post', 'post/' + first, 'Pear');
    await shot('media', 'media', 'Sourdough card');
    await shot('accounts', 'accounts', 'Social accounts');
    await shot('phone', 'home', 'Next to go out', 390, 844);
    await b.scheme('dark');
    await shot('dark', 'home', 'Next to go out');
    console.log('ok  pictures in docs/images');
  }
  assert.deepEqual(b.problems, [], 'the browser reported problems');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await b.close();
  app.kill();
  await new Promise(r => (app.exitCode === null ? app.once('exit', r) : r(0)));
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exitCode = failed ? 1 : 0;
