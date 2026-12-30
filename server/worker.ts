import { type Core, setSetting, setting } from './core.ts';

const HOLD_MS = 90e3;
/** Only one running copy of the app may do background work. "force" is for a copy that has just started:
 *  the older one then stops at its next turn. Each post is claimed in the database, so both can never send it. */
export function takeLead(c: Core, me: string, force = false): boolean {
  return c.db.tx(() => {
    const now = c.now(),
      [id, until] = setting(c, 'worker', '|').split('|');
    if (!force && id !== me && until && until > now.toISOString()) return false;
    setSetting(c, 'worker', `${me}|${new Date(now.getTime() + HOLD_MS).toISOString()}`);
    return true;
  });
}
export const leads = (c: Core, me: string) => setting(c, 'worker', '').startsWith(me + '|');
/** Lets the next copy start at once instead of waiting until the hold ends. */
export const releaseLead = (c: Core, me: string) =>
  c.db.tx(() => {
    if (leads(c, me)) setSetting(c, 'worker', '|');
  });
