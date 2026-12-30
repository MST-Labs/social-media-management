import { lookup as lookupCb } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent } from 'undici';
import type { Core } from './core.ts';
import { bad } from './core.ts';
import { VERSION } from './env.ts';
import { type FetchLike, NetworkError } from './networks/types.ts';

const blocked = new BlockList();
for (const [n, p] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(n, p, 'ipv4');
for (const [n, p] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['fec0::', 10],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2002::', 16],
] as const)
  blocked.addSubnet(n, p, 'ipv6');
export function isPrivate(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivate(mapped[1]!);
  if (/^::ffff:/i.test(ip)) return true;
  return blocked.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
/** Checks the address again at the moment of connecting, so a name that changes its address in between is refused too. */
export const publicLookup: LookupFunction = (host, o, done) =>
  lookupCb(host, { ...o, all: true }, (e, list) => {
    if (e) return done(e, '', 4);
    if (!list.length || list.some(x => isPrivate(x.address)))
      return done(
        Object.assign(new Error('That address points to a private network and is blocked for safety.'), { code: 'EBLOCKED' }),
        '',
        4,
      );
    if (o.all) return (done as unknown as (e: null, l: typeof list) => void)(null, list);
    done(null, list[0]!.address, list[0]!.family);
  });
const agent = new Agent({ connect: { lookup: publicLookup } });
const publicFetch = (c: Core, url: string, init: RequestInit) =>
  c.fetch(url, c.allowPrivateHosts ? init : ({ ...init, dispatcher: agent } as RequestInit));
/** Refuses addresses inside the home network or this computer, so a pasted link cannot be used to reach private devices. */
export async function assertPublicUrl(c: Core, raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw bad('That is not a valid web address. It should start with https://');
  }
  if (c.allowPrivateHosts) return u;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw bad('Only http and https addresses are allowed.');
  if (u.username || u.password) throw bad('The address must not contain a username or password.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(host)
    ? [host]
    : (
        await lookup(host, { all: true }).catch(() => {
          throw bad(`The address ${host} could not be found.`);
        })
      ).map(x => x.address);
  if (!ips.length || ips.some(isPrivate)) throw bad('That address points to a private network and is blocked for safety.');
  return u;
}
/** GET with redirects checked one by one and a size limit. */
export async function safeGet(c: Core, raw: string, maxBytes = 3_000_000): Promise<{ body: string; url: string }> {
  let url = raw;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublicUrl(c, url);
    const r = await publicFetch(c, url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: {
        'user-agent': `SocialMediaManagement/${VERSION} (feed reader)`,
        accept: 'application/rss+xml, application/atom+xml, application/json, text/xml, */*;q=0.5',
      },
    });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) {
      await r.body?.cancel();
      url = new URL(loc, url).href;
      continue;
    }
    if (!r.ok) {
      await r.body?.cancel();
      throw bad(`The site answered with error ${r.status}.`);
    }
    const parts: Uint8Array[] = [];
    let n = 0;
    for await (const ch of r.body as unknown as AsyncIterable<Uint8Array>) {
      n += ch.length;
      if (n > maxBytes) throw bad('That page is too large to read.');
      parts.push(ch);
    }
    return { body: Buffer.concat(parts).toString('utf8'), url };
  }
  throw bad('The address redirects too many times.');
}
/** The fetch given to network adapters: private addresses are refused and redirects are not followed. */
export const guarded =
  (c: Core): FetchLike =>
  async (url, init) => {
    try {
      await assertPublicUrl(c, url);
    } catch (e) {
      if (/could not be found/.test((e as Error).message))
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      throw new NetworkError('permanent', (e as Error).message);
    }
    try {
      return await publicFetch(c, url, { ...init, redirect: 'manual' });
    } catch (e) {
      const x = (e as { cause?: { code?: string; message?: string } }).cause;
      if (x?.code === 'EBLOCKED') throw new NetworkError('permanent', x.message!);
      throw e;
    }
  };
