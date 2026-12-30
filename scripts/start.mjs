// Gets everything ready and starts the app. Used by the start files for Windows, macOS and Linux.
// Plain JavaScript on purpose: an old Node.js must still be able to run this and explain what is wrong.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const NEED = 26;
const say = text => console.log('\n' + text);
function stop(text) {
  console.error('\n' + text + '\n');
  process.exit(1);
}

if (Number(process.versions.node.split('.')[0]) < NEED)
  stop(
    `This app needs Node.js ${NEED} or newer, and this computer has ${process.versions.node}.\nInstall the version marked LTS from https://nodejs.org and start this file again.`,
  );
process.chdir(root);
if (existsSync('.env')) process.loadEnvFile('.env');
const port = Number(process.env.PORT || 4820);
const checkOnly = process.argv.includes('--prepare');

// Same calculation as copyId in server/env.ts: which folder and which version is this?
const place = process.platform === 'win32' ? process.cwd().toLowerCase() : process.cwd();
const copyId = createHash('sha256')
  .update(`${place}|${JSON.parse(readFileSync('package.json', 'utf8')).version}`)
  .digest('hex')
  .slice(0, 16);
const running = () =>
  fetch(`http://127.0.0.1:${port}/api/health?copy=${copyId}`, { signal: AbortSignal.timeout(2000) })
    .then(r => r.json())
    .then(b => (b.app !== 'social-media-management' ? 'no' : b.same ? 'same' : 'other'))
    .catch(() => 'no');
function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true })
    .on('error', () => {})
    .unref();
}
const npm = (...args) =>
  spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;
function hash(paths) {
  const h = createHash('sha256'),
    add = p => {
      if (!existsSync(p)) return;
      let list;
      try {
        list = readdirSync(p);
      } catch {
        h.update(p).update(readFileSync(p));
        return;
      }
      for (const f of list.sort()) if (f !== 'dist' && !f.startsWith('dist-')) add(join(p, f));
    };
  paths.forEach(add);
  return h.digest('hex');
}
const read = f => (existsSync(f) ? readFileSync(f, 'utf8') : '');

const found = await running();
if (found === 'other' && !checkOnly)
  stop(
    'An older version, or a copy in another folder, is still running. Close its window first, then start this file again.\nTo run two copies next to each other, give one of them another port. See docs/TROUBLESHOOTING.md.',
  );
if (found === 'same' && !checkOnly) {
  say('Social Media Management is already running. Opening it in your browser.');
  openBrowser(`http://127.0.0.1:${port}`);
  process.exit(0);
}

// 1. The free building blocks. Again after an update of the app that needs other ones.
const lock = hash(['package-lock.json']) + process.platform + process.arch,
  lockMark = join('node_modules', '.smm-installed');
if (read(lockMark) !== lock) {
  say('Downloading the free building blocks. This happens at the first start and after some updates. It takes a few minutes.');
  if (!npm('ci', '--no-fund', '--no-audit')) {
    say('That did not work completely. Trying again without the video tool.');
    if (!npm('ci', '--no-fund', '--no-audit', '--ignore-scripts'))
      stop(
        'The building blocks could not be downloaded. Check your internet connection and start this file again.\nMore help: docs/TROUBLESHOOTING.md',
      );
  }
  writeFileSync(lockMark, lock);
}
const ffmpeg = process.env.FFMPEG_BIN || join('node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
if (!existsSync(ffmpeg) && !process.env.FFMPEG_BIN) npm('rebuild', 'ffmpeg-static'); // it failed before: try again, without touching the rest
if (!existsSync(ffmpeg))
  say('Note: the video tool FFmpeg is missing, so videos cannot be added yet. Pictures and texts work. See docs/TROUBLESHOOTING.md.');

// 2. The screens. Again after every update.
const source = hash(['web', 'server', 'package-lock.json']),
  screenMark = join('web', 'dist', '.built');
if (read(screenMark) !== source) {
  say('Preparing the screens. This happens at the first start and after an update.');
  // Vite is started directly: npm cannot do this in a folder with an & in its name.
  const vite = join('node_modules', 'vite', 'bin', 'vite.js');
  if (spawnSync(process.execPath, [vite, 'build', 'web'], { stdio: 'inherit' }).status !== 0)
    stop('The screens could not be prepared. The lines above say what went wrong.\nMore help: docs/TROUBLESHOOTING.md');
  writeFileSync(screenMark, source);
}
if (checkOnly) {
  say('Everything is ready.');
  process.exit(0);
}

// 3. The app itself. It stops when this window is closed or Ctrl+C is pressed.
const app = spawn(process.execPath, [join('server', 'main.ts')], {
  stdio: 'inherit',
  env: { ...process.env, SMM_OPEN: process.env.SMM_OPEN ?? '1' },
});
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(s, () => {
    if (process.platform !== 'win32') app.kill(s);
  });
app.on('exit', code => {
  if (code) console.error('\nSocial Media Management stopped because of a problem. The lines above say what went wrong.\n');
  process.exit(code ?? 0);
});
