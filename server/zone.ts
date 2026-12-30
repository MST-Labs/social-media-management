/** "Europe/Berlin" becomes "Berlin time". Used by the server and the dashboard. */
export function zoneLabel(zone: string): string {
  const city = zone.split('/').at(-1)!.replaceAll('_', ' ');
  return zone.includes('/') && !zone.startsWith('Etc/') ? `${city} time` : city;
}
export function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return /^[A-Za-z]/.test(zone);
  } catch {
    return false;
  }
}
