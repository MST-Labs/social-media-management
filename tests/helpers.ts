import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createBrand } from '../server/brands.ts';
import { type Core, createCore, OWNER, setSetting } from '../server/core.ts';
import { newId } from '../server/db.ts';
import { importFile } from '../server/media.ts';
import { type Adapter, NetworkError, type PublishInput } from '../server/networks/types.ts';
import { Vault } from '../server/vault.ts';

export const KEY = randomBytes(32);
export function world(o: { fetch?: Core['fetch']; dir?: string } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'smm-test-'));
  let t = Date.parse('2027-01-04T08:00:00Z');
  const sent: PublishInput[] = [],
    fail: (NetworkError | 'hang')[] = [];
  let found: 'yes' | 'no' | 'none' = 'none',
    release = () => {};
  const fake: Adapter = {
    network: 'bluesky',
    async verify(cr) {
      if (cr.appPassword === 'bad') throw new NetworkError('auth', 'Wrong password');
      return { remoteAccountId: 'did:1', handle: '@' + cr.identifier, displayName: 'T' };
    },
    async publish(_c, i) {
      const f = fail.shift();
      if (f === 'hang')
        await new Promise<void>(r => {
          release = r;
        });
      else if (f) throw f;
      sent.push(i);
      return { remoteId: 'r' + sent.length, url: 'https://example.com/' + sent.length };
    },
    async findExisting(_c, k) {
      if (found === 'none') throw new NetworkError('transient', 'offline');
      return found === 'yes' ? { remoteId: 'found-' + k } : null;
    },
    async confirm() {
      return true;
    },
    async postMetrics() {
      return [{ name: 'likes', value: 7 }];
    },
    async accountMetrics() {
      return [{ name: 'followers', value: 100 }];
    },
    async inbox() {
      return {
        messages: [
          {
            remoteId: 'm1',
            kind: 'comment',
            author: 'ann',
            text: 'What is the PRICE?',
            receivedAt: new Date(t).toISOString(),
            context: {},
          },
          { remoteId: 'm2', kind: 'comment', author: 'ann', text: 'price please', receivedAt: new Date(t).toISOString(), context: {} },
        ],
        cursor: 'c1',
      };
    },
    async reply() {
      return { remoteId: 'rep1' };
    },
  };
  const c = createCore({
    dataDir: dir,
    vault: new Vault(KEY),
    adapters: { bluesky: fake },
    now: () => new Date(t),
    fetch:
      o.fetch ??
      (async () => {
        throw new Error('No network in tests');
      }),
    allowPrivateHosts: true,
  });
  const brand = createBrand(c, OWNER, { name: 'Test', pillars: ['security', 'websites'], bannedWords: ['cheap'], hashtags: ['demo'] });
  const account = (mode: 'live' | 'simulated', network = 'bluesky') => {
    const id = newId();
    c.db.insert('accounts', {
      id,
      brand_id: brand.id,
      network,
      mode,
      handle: '@' + mode,
      display_name: mode,
      daily_limit: 5,
      created_at: new Date(t).toISOString(),
      credentials: mode === 'live' ? c.vault.seal({ identifier: 'x', appPassword: 'y' }, 'account:' + id) : null,
    });
    return id;
  };
  setSetting(c, 'live_publishing', 'on');
  return {
    c,
    dir,
    brand,
    account,
    sent,
    fail,
    release: () => release(),
    setFound: (f: typeof found) => {
      found = f;
    },
    pass: (ms: number) => {
      t += ms;
    },
    set: (iso: string) => {
      t = Date.parse(iso);
    },
    async image(name = 'pic', rights = 'owned') {
      const f = join(dir, newId() + '.png');
      await sharp({
        create: { width: 300, height: 200, channels: 3, background: { r: name.length * 9, g: 80, b: Math.floor(Math.random() * 255) } },
      })
        .png()
        .toFile(f);
      return (await importFile(c, OWNER, brand.id, f, { name, rights, alt: 'x' })).media;
    },
    close() {
      c.db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export const MIN = 60e3,
  HOUR = 3600e3,
  DAY = 864e5;
