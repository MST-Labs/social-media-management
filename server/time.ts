import { validZone } from './zone.ts';

// All times are stored in UTC and shown in the time zone the owner chose. Wall-clock arithmetic is done in that zone,
// so "every day at 09:00" stays 09:00 when the clocks change.
const computerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
/** Before the owner has chosen: SMM_TZ, otherwise the zone of this computer. */
export const defaultZone = (): string => {
  const z = process.env.SMM_TZ;
  return z && validZone(z) ? z : computerZone();
};
export let TZ = defaultZone();
export function setZone(zone: string): void {
  TZ = validZone(zone) ? zone : defaultZone();
}
export interface Recurrence {
  unit: 'day' | 'week' | 'month';
  every: number;
  until: string;
}
export function localToUtc(local: string): string {
  return new Date(Temporal.PlainDateTime.from(local).toZonedDateTime(TZ, { disambiguation: 'compatible' }).epochMilliseconds).toISOString();
}
export function utcToLocal(iso: string): string {
  return Temporal.Instant.from(iso).toZonedDateTimeISO(TZ).toPlainDateTime().toString({ smallestUnit: 'minute' });
}
/** n-th occurrence counted from the first one, so month lengths do not cause drift. Null after the end date. */
export function occurrence(anchorLocal: string, r: Recurrence, n: number): string | null {
  const k = n * r.every;
  const d = Temporal.PlainDateTime.from(anchorLocal).add(r.unit === 'day' ? { days: k } : r.unit === 'week' ? { weeks: k } : { months: k });
  return Temporal.PlainDate.compare(d.toPlainDate(), Temporal.PlainDate.from(r.until)) > 0 ? null : d.toString({ smallestUnit: 'minute' });
}
export interface Schedule {
  type: 'every' | 'daily';
  minutes?: number;
  time?: string;
  days?: number[];
}
export function nextRun(s: Schedule, from: Date): string {
  if (s.type === 'every') return new Date(from.getTime() + (s.minutes ?? 60) * 60000).toISOString();
  const now = Temporal.Instant.fromEpochMilliseconds(from.getTime()).toZonedDateTimeISO(TZ);
  const t = Temporal.PlainTime.from(s.time ?? '08:00');
  for (let i = 0; i < 8; i++) {
    const day = now.toPlainDate().add({ days: i });
    if (s.days?.length && !s.days.includes(day.dayOfWeek)) continue;
    const z = day.toZonedDateTime({ timeZone: TZ, plainTime: t });
    if (z.epochMilliseconds > from.getTime()) return new Date(z.epochMilliseconds).toISOString();
  }
  throw new Error('Schedule has no next run');
}
