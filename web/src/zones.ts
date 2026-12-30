/** Every zone this browser knows, for a list. The current choice is always in it. */
export function zoneOptions(current: string): [string, string][] {
  const all = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', current]);
  return [...all].sort().map(z => [z, z.replaceAll('_', ' ')]);
}
