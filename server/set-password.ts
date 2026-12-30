// Chooses or replaces the owner's password on the computer where the data is stored. Signs every browser out and stops every AI connection and script.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Db } from './db.ts';
import { dataDir, loadEnv } from './env.ts';
import { hashPassword } from './vault.ts';

export function setPassword(dir: string, password: string, now = new Date()) {
  if (password.length < 12 || password.length > 200) throw new Error('Use at least 12 characters.');
  const file = join(dir, 'app.db');
  if (!existsSync(file)) throw new Error('Start Social Media Management once before you set a password.');
  const d = new Db(file);
  try {
    d.tx(() => {
      d.run(
        "INSERT INTO owner(id,name,pass_hash,created_at) VALUES(1,'owner',?,?) ON CONFLICT(id) DO UPDATE SET pass_hash=excluded.pass_hash",
        hashPassword(password),
        now.toISOString(),
      );
      d.run('DELETE FROM sessions');
      d.run('UPDATE api_tokens SET revoked_at=? WHERE revoked_at IS NULL', now.toISOString());
      d.insert('audit', {
        at: now.toISOString(),
        actor: 'owner:this computer',
        action: 'password.set',
        entity: 'owner',
        brand_id: null,
        detail: '',
      });
    });
  } finally {
    d.close();
  }
}
/** Asks several questions without showing the answers. One reader for all of them, so nothing typed early is lost. */
function hidden(questions: string[]): Promise<string[]> {
  const i = process.stdin,
    got: string[] = [];
  let v = '';
  return new Promise((done, no) => {
    const stop = () => {
        i.off('keypress', key);
        i.off('end', end);
        if (i.isTTY) i.setRawMode(false);
        i.pause();
      },
      ask = () => process.stdout.write(questions[got.length]!);
    const line = () => {
      got.push(v);
      v = '';
      process.stdout.write('\n');
      if (got.length < questions.length) ask();
      else {
        stop();
        done(got);
      }
    };
    const end = () => {
      if (v) line();
      if (got.length < questions.length) {
        stop();
        no(new Error('Nothing was changed: the password was not typed twice.'));
      }
    };
    const key = (s: string | undefined, k: { name?: string; ctrl?: boolean }) => {
      if (got.length === questions.length) return;
      if (k.ctrl && k.name === 'c') process.exit(1);
      if (k.name === 'return' || k.name === 'enter') line();
      else if (k.name === 'backspace') v = v.slice(0, -1);
      else if (s && !k.ctrl) v += s;
    };
    emitKeypressEvents(i);
    i.on('keypress', key);
    i.on('end', end);
    if (i.isTTY) i.setRawMode(true);
    i.resume();
    ask();
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [one, two] = await hidden(['New password, at least 12 characters (nothing appears while you type): ', 'Type it again: ']);
    if (one !== two) throw new Error('The two passwords are different. Nothing was changed.');
    loadEnv();
    setPassword(dataDir(), one!);
    console.log(
      'The new password is saved. Sign in again in your browser. Connections of AI assistants and scripts were stopped too; make new ones on the page Connect AI.',
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
