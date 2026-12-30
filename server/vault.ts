import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Encrypts stored credentials with AES-256-GCM. On Windows the key file is locked to this Windows user (DPAPI). */
export class Vault {
  private key: Buffer;
  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('The master key must be 32 bytes.');
    this.key = key;
  }
  seal(value: unknown, bind: string): string {
    const iv = randomBytes(12),
      c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(bind));
    const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join('.');
  }
  open<T>(sealed: string, bind: string): T {
    const [v, iv, tag, body] = sealed.split('.');
    if (v !== 'v1') throw new Error('Unknown credential format.');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv!, 'base64'), { authTagLength: 16 });
    d.setAAD(Buffer.from(bind));
    d.setAuthTag(Buffer.from(tag!, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(body!, 'base64')), d.final()]).toString('utf8')) as T;
  }
  /** Finds or makes the key of this data folder. SMM_MASTER_KEY wins over the key file. */
  static load(dataDir: string): Vault {
    const env = process.env.SMM_MASTER_KEY;
    if (env) return new Vault(Buffer.from(env, 'base64'));
    const file = join(dataDir, 'master.key'),
      win = process.platform === 'win32';
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8').trim();
      if (!win) {
        chmodSync(file, 0o600);
        if (/^[A-Za-z0-9+/]{43}=$/.test(text)) return new Vault(Buffer.from(text, 'base64'));
      } else {
        try {
          return new Vault(Buffer.from(dpapi('Unprotect', text), 'base64'));
        } catch (e) {
          if (!protectionWorks())
            throw new Error('Windows could not open the key file of this app. Restart the computer and try again.', { cause: e });
        }
      }
      // The data came from another computer or another user. That key can never be opened here, so a new one is made.
      renameSync(file, `${file}.other-computer-${Date.now()}`);
    }
    const key = randomBytes(32),
      text = key.toString('base64');
    writeFileSync(file, win ? dpapi('Protect', text) : text + '\n', { flag: 'wx', mode: 0o600 });
    return new Vault(key);
  }
}
/** Tells "this file is from another computer" apart from "Windows protection does not work right now". */
function protectionWorks(): boolean {
  const v = randomBytes(32).toString('base64');
  try {
    return dpapi('Unprotect', dpapi('Protect', v)) === v;
  } catch {
    return false;
  }
}
function dpapi(op: 'Protect' | 'Unprotect', b64: string): string {
  // The value goes through standard input so that it never appears in a process list.
  const script = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$i=[Console]::In.ReadToEnd().Trim();[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}([Convert]::FromBase64String($i),$null,'CurrentUser'))`;
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: b64,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  }).trim();
}
export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export function hashPassword(p: string): string {
  const s = randomBytes(16);
  return `${s.toString('base64')}.${scryptSync(p, s, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('base64')}`;
}
export function checkPassword(p: string, stored: string): boolean {
  const [s, h] = stored.split('.');
  return timingSafeEqual(
    scryptSync(p, Buffer.from(s!, 'base64'), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }),
    Buffer.from(h!, 'base64'),
  );
}
