// The text of the post editor, without any screen code, so it can be tested.

import type { YouTubeOptions } from '../../server/networks/youtube-options.ts';
import type { Post } from './types.ts';

export interface Draft {
  title: string;
  body: string;
  hashtags: string;
  link: string;
  aiLabel: boolean;
  aiAssisted: boolean;
  evergreen: boolean;
  campaignId: string;
  mediaIds: string[];
  targets: Record<string, string>;
  youtube: Record<string, YouTubeOptions>;
  plannedAt: string;
  unit: 'none' | 'day' | 'week' | 'month';
  every: number;
  until: string;
}
export const dateOf = (p: Post) => p.scheduledLocal ?? p.plannedLocal ?? '';
/** Files and accounts that no longer exist are left out, because the editor cannot show them. all = exactly what is stored. */
export const fromPost = (p: Post, all = false): Draft => ({
  title: p.title,
  body: p.body,
  hashtags: p.hashtags.join(', '),
  link: p.link ?? '',
  aiLabel: p.aiLabel,
  aiAssisted: p.aiAssisted,
  evergreen: p.evergreen,
  campaignId: p.campaignId ?? '',
  mediaIds: p.media.filter(m => all || !m.deleted).map(m => m.id),
  targets: Object.fromEntries(p.targets.filter(t => all || !t.removed).map(t => [t.accountId, t.text ?? ''])),
  youtube: Object.fromEntries(p.targets.filter(t => t.youtube && (all || !t.removed)).map(t => [t.accountId, t.youtube!])),
  plannedAt: dateOf(p),
  unit: p.recurrence?.unit ?? 'none',
  every: p.recurrence?.every ?? 1,
  until: p.recurrence?.until ?? '',
});
export const tags = (s: string) =>
  s
    .split(/[\s,]+/)
    .map(t => t.trim().replace(/^#+/, ''))
    .filter(Boolean);
export function toBody(d: Draft) {
  const { hashtags, targets, youtube, plannedAt, unit, every, until, campaignId, ...x } = d;
  return {
    ...x,
    link: d.link.trim(),
    hashtags: tags(hashtags),
    campaignId: campaignId || null,
    plannedAt: plannedAt || null,
    recurrence: unit === 'none' ? null : { unit, every, until },
    targets: Object.entries(targets).map(([accountId, text]) => ({
      accountId,
      text: text || null,
      ...(youtube[accountId] ? { youtube: youtube[accountId] } : {}),
    })),
  };
}
/** Only what you changed. Sending the rest would undo changes made somewhere else, such as a new date in the calendar. */
export function changes(d: Draft, opened: Draft): Partial<ReturnType<typeof toBody>> {
  const a = toBody(d),
    b = toBody(opened);
  return Object.fromEntries(Object.entries(a).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(b[k as keyof typeof b])));
}
