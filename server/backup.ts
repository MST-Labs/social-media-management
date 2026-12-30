import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { Core } from './core.ts';
import { Db } from './db.ts';
import { backupDir, dataDir as defaultData, loadEnv, PORT, privateDir } from './env.ts';
import { setZone, TZ } from './time.ts';

const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, '-').slice(0, 19);
/** Consistent copy of a database that may be in use. */
export function copyDb(file: string, dest: string) {
  const d = new DatabaseSync(file, { readOnly: true });
  try {
    d.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
  } finally {
    d.close();
  }
  const k = new DatabaseSync(dest, { readOnly: true });
  try {
    const r = k.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (r.integrity_check !== 'ok') throw new Error('The backup is damaged: ' + r.integrity_check);
  } finally {
    k.close();
  }
}
export function fullBackup(dataDir: string, outDir: string, now = new Date()): string {
  if (!existsSync(join(dataDir, 'app.db'))) throw new Error('There is nothing to back up yet. Start the app once first.');
  const dir = join(privateDir(outDir), stamp(now)),
    part = dir + '.unfinished'; // gets its real name when everything is in it, so half a backup is never offered
  rmSync(part, { recursive: true, force: true });
  try {
    privateDir(part);
    copyDb(join(dataDir, 'app.db'), join(part, 'app.db'));
    cpSync(join(dataDir, 'media'), join(part, 'media'), { recursive: true });
    if (existsSync(join(dataDir, 'master.key'))) cpSync(join(dataDir, 'master.key'), join(part, 'master.key'));
    renameSync(part, dir);
  } catch (e) {
    rmSync(part, { recursive: true, force: true });
    throw e;
  }
  return dir;
}
/** Accepts a full backup folder, or one daily .db file, which is combined with the current pictures. The current data folder is moved aside, never deleted. Everyone is signed out and old connections stop. */
export function restore(backup: string, dataDir: string, now = new Date()): string | null {
  const daily = /\.db$/.test(backup) && existsSync(backup);
  if (!daily && !existsSync(join(backup, 'app.db'))) throw new Error('That folder does not contain a backup.');
  if (daily && !existsSync(join(dataDir, 'media'))) throw new Error('A daily file holds no pictures. Use a full backup folder instead.');
  let old: string | null = null;
  if (existsSync(dataDir)) {
    old = `${dataDir}-before-restore-${stamp(now)}`;
    renameSync(dataDir, old);
  }
  try {
    if (daily) {
      mkdirSync(dataDir, { recursive: true });
      const from = backup.startsWith(dataDir + sep) ? old + backup.slice(dataDir.length) : backup;
      copyDb(from, join(dataDir, 'app.db'));
      for (const x of ['media', 'master.key', 'daily-backups'])
        if (existsSync(join(old!, x))) cpSync(join(old!, x), join(dataDir, x), { recursive: true });
    } else cpSync(backup, dataDir, { recursive: true });
    const d = new Db(join(dataDir, 'app.db'));
    d.run('DELETE FROM sessions');
    d.run('UPDATE api_tokens SET revoked_at=? WHERE revoked_at IS NULL', now.toISOString());
    d.run("INSERT INTO settings(key,value) VALUES('restored','yes') ON CONFLICT(key) DO UPDATE SET value='yes'");
    d.close();
    return old;
  } catch (e) {
    rmSync(dataDir, { recursive: true, force: true });
    if (old) renameSync(old, dataDir);
    throw e;
  }
}
/** Once a day, database only, last 7 kept. */
export function dailyBackup(c: Core) {
  const dir = join(c.dataDir, 'daily-backups'),
    f = join(dir, c.now().toISOString().slice(0, 10) + '.db');
  if (existsSync(f)) return;
  mkdirSync(dir, { recursive: true });
  const tmp = f + '.tmp';
  rmSync(tmp, { force: true });
  copyDb(join(c.dataDir, 'app.db'), tmp);
  renameSync(tmp, f);
  for (const x of readdirSync(dir)
    .filter(n => /^\d{4}-\d\d-\d\d\.db$/.test(n))
    .sort()
    .slice(0, -7))
    rmSync(join(dir, x));
}
/** Date of the newest daily backup, or null. */
export const lastBackup = (c: Core): string | null => {
  const dir = join(c.dataDir, 'daily-backups');
  return existsSync(dir)
    ? (readdirSync(dir)
        .filter(n => /^\d{4}-\d\d-\d\d\.db$/.test(n))
        .sort()
        .at(-1)
        ?.slice(0, 10) ?? null)
    : null;
};

/** Everything that can be put back, newest first. */
export function listBackups(dataDir: string, outDir: string): { path: string; at: Date; full: boolean }[] {
  const names = (d: string) => (existsSync(d) ? readdirSync(d) : []),
    out: { path: string; at: Date; full: boolean }[] = [];
  for (const n of names(outDir)) {
    const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)$/.exec(n);
    if (m && existsSync(join(outDir, n, 'app.db')))
      out.push({ path: join(outDir, n), at: new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`), full: true });
  }
  for (const n of names(join(dataDir, 'daily-backups')))
    if (/^\d{4}-\d\d-\d\d\.db$/.test(n)) {
      const path = join(dataDir, 'daily-backups', n);
      out.push({ path, at: statSync(path).mtime, full: false });
    }
  return out.sort((x, y) => +y.at - +x.at);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnv();
  const data = defaultData(),
    i = process.argv.indexOf('--restore'),
    out = backupDir();
  if (i > 0 || process.argv.includes('--choose')) {
    const on = await fetch(`http://127.0.0.1:${process.env.PORT ?? PORT}/api/health`).then(
      r => r.ok,
      () => false,
    );
    if (on) {
      console.error('Close Social Media Management first, then run this again.');
      process.exit(1);
    }
    const from = i > 0 ? resolve(process.argv[i + 1] ?? '') : await choose();
    if (!from) {
      console.log('Nothing was changed.');
      process.exit(0);
    }
    const old = restore(from, data);
    console.log(
      `Restored. Publishing is paused until you check the waiting posts.${old ? '\nYour previous data was kept in: ' + old : ''}`,
    );
  } else
    try {
      console.log(`Backup saved in: ${fullBackup(data, out)}\n\nCopy that folder to another disk or a USB stick now and then.`);
    } catch (e) {
      console.error('No backup was made. ' + (e as Error).message);
      process.exit(1);
    }
  async function choose(): Promise<string | null> {
    setZone('');
    const l = listBackups(data, out);
    if (!l.length) {
      console.log('There are no backups yet.');
      return null;
    }
    console.log('Which backup do you want to put back?\n');
    l.forEach((b, n) =>
      console.log(
        `  ${n + 1}.  ${b.at.toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' })}   ${b.full ? 'Complete, with pictures' : 'Daily: texts, planning and history. Your current pictures stay'}`,
      ),
    );
    const r = createInterface({ input: process.stdin }),
      lines = r[Symbol.asyncIterator](),
      ask = async (q: string) => {
        process.stdout.write(q);
        const x = await lines.next();
        return x.done ? '' : x.value.trim();
      };
    try {
      const pick = l[Number(await ask('\nType the number and press Enter. To stop, only press Enter: ')) - 1];
      if (!pick) return null;
      console.log(
        '\nEverything in the app goes back to that moment. What you have now is moved to a separate folder, not deleted. Publishing stays paused until you have checked the waiting posts.',
      );
      return /^yes$/i.test(await ask('Type yes and press Enter to continue: ')) ? pick.path : null;
    } finally {
      r.close();
    }
  }
}
