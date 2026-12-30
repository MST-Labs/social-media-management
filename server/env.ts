// Settings that come from outside the app: a .env file, environment variables and the computer itself.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const appDir = join(import.meta.dirname, '..');
export const VERSION = (JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as { version: string }).version;
export const PORT = 4820;
/** Lets the start file see whether the running app is this folder and this version. Same calculation in scripts/start.mjs. */
export const copyId = createHash('sha256')
  .update(`${process.platform === 'win32' ? appDir.toLowerCase() : appDir}|${VERSION}`)
  .digest('hex')
  .slice(0, 16);

/** Reads .env next to package.json when it exists. Real environment variables win. Call this once, first thing, in every program. */
export function loadEnv(): void {
  const file = join(appDir, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}
type Env = Record<string, string | undefined>;
/** The usual place for personal app data. Each user of the computer has their own, and updating the app never touches it. */
export function homeFor(env: Env = process.env, platform: string = process.platform, home: string = homedir()): string {
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Social Media Management');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Social Media Management');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'social-media-management');
}
export const dataDir = (env: Env = process.env): string => resolve(env.SMM_DATA || join(homeFor(env), 'data'));
export const backupDir = (env: Env = process.env): string => resolve(env.SMM_BACKUPS || join(dirname(dataDir(env)), 'backups'));
/** Only the user who runs the app may look inside. On Windows the profile folder already has that protection. */
export function privateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(dir, 0o700);
  return dir;
}
