// Stops keys and private data before they are published: npm run check:private
// Looks at every file that git would publish. With --history it also looks at every earlier version.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { appDir } from '../server/env.ts';

const git = (...a: string[]) => execFileSync('git', a, { cwd: appDir, maxBuffer: 1 << 30 });
/** Files that never belong in the repository, whatever is in them. */
const FORBIDDEN =
  /(^|\/)(\.env(\.(?!example$).*)?|master\.key.*|client_secret.*|id_(rsa|ed25519).*|data|backups|test-output|node_modules|dist)(\/|$)|\.(db|db-wal|db-shm|sqlite3?|log|pem|p12|pfx|key|mp4|mov|webm|mp3|wav|zip|7z|sql|csv|bak)$/i;
const ALLOWED = new Set(['tests/test.env', 'tests/preview.env', 'tests/demo.env']);
const PATTERNS: [string, RegExp][] = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['Google key', /AIza[\w-]{35}|GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}|1\/\/0[\w-]{30,}/],
  ['Google client', /\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com/],
  ['Meta key', /\bEAA[A-Za-z0-9]{40,}|\bTHA[A-Za-z0-9]{40,}/],
  ['Telegram key', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ['GitHub key', /\bgh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}/],
  ['AI key', /\bsk-[A-Za-z0-9_-]{24,}/],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack key or hook', /xox[abprs]-[\w-]{10,}|hooks\.slack\.com\/services\/T[A-Z0-9]{6,}/],
  ['Discord hook', /discord(app)?\.com\/api\/webhooks\/\d{15,}/],
  ['key of this app', /\bsmm_[A-Za-z0-9_-]{40,}/],
  ['signed token', /\beyJ[\w-]{15,}\.eyJ[\w-]{15,}\.[\w-]{15,}/],
  [
    'personal folder',
    /[A-Za-z]:[\\/]+Users[\\/]+(?!(Public|you|name)\b)[\w.-]+|\/(home|Users)\/(?!(you|name|node|runner)\b)[a-z][\w.-]+\//,
  ],
  [
    'e-mail address',
    /[\w.+-]+@(?!www\.|(example|test|localhost|social\.example)\b)[a-z0-9-]+(\.[a-z0-9-]+)*\.(?!example\b|test\b|invalid\b|png\b|svg\b|js\b|ts\b)[a-z]{2,}\b/i,
  ],
  ['phone number', /(?<![\w.+-])\+\d{2}[ -]?\(?\d{1,3}\)?([ -]\d{2,4}){2,4}\b/],
];
const SKIP_TEXT = /^(package-lock\.json|LICENSE)$/;

const problems: string[] = [];
function look(name: string, body: Buffer, where: string) {
  if (FORBIDDEN.test(name) && !ALLOWED.has(name)) problems.push(`${where}${name}: this kind of file must stay private`);
  if (body.length > 1_500_000) problems.push(`${where}${name}: larger than 1.5 MB`);
  const wide = body[0] === 0xff && body[1] === 0xfe; // text as Windows sometimes writes it
  if (body.includes(0) && !wide) {
    // Pictures can carry the name, the place or the program of their maker.
    const t = body.toString('latin1');
    if (/\bExif\b|eXIf|<x:xmpmeta|[tiz](EXt|TXt)|tIME/.test(t)) problems.push(`${where}${name}: the picture has hidden notes`);
    return;
  }
  if (SKIP_TEXT.test(name)) return;
  for (const [i, line] of body
    .toString(wide ? 'utf16le' : 'utf8')
    .split('\n')
    .entries())
    for (const [what, p] of PATTERNS)
      if (p.test(line) && !line.includes('check-private: ok')) problems.push(`${where}${name}:${i + 1}: looks like a ${what}`);
}
const list = (s: Buffer) => s.toString('utf8').split('\0').filter(Boolean);
let looked = 0;
if (process.argv.includes('--history')) {
  const seen = new Set<string>();
  for (const who of new Set(git('log', '--all', '--format=%ae%n%ce').toString('utf8').trim().split('\n')))
    if (!/@users\.noreply\.github\.com$|^noreply@github\.com$/.test(who))
      problems.push('A version was saved with a private e-mail address. Use the noreply address of GitHub.');
  for (const line of git('rev-list', '--objects', '--all').toString('utf8').split('\n')) {
    const [id, ...n] = line.split(' '),
      name = n.join(' ');
    if (!id || !name || seen.has(id + ' ' + name)) continue;
    seen.add(id + ' ' + name);
    if (git('cat-file', '-t', id).toString().trim() !== 'blob') continue;
    look(name, git('cat-file', 'blob', id), id.slice(0, 7) + ' ');
    looked++;
  }
} else
  for (const f of list(git('ls-files', '-z', '--cached', '--others', '--exclude-standard'))) {
    const p = join(appDir, f);
    if (!existsSync(p) || !statSync(p).isFile()) continue;
    look(f, readFileSync(p), '');
    looked++;
  }
for (const p of problems) console.error(p);
console.log(`${looked} files looked at, ${problems.length} problems.`);
process.exitCode = problems.length || !looked ? 1 : 0;
