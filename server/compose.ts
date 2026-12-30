/** The exact text that is sent to one account. The preview on screen uses this same function. */
export function compose(p: { body: string; hashtags: string[]; link: string; aiLabel: boolean }, override?: string | null): string {
  const main = override?.trim() ? override : p.body;
  return [
    main,
    p.link && !main.includes(p.link) ? p.link : '',
    p.hashtags.map(t => '#' + t.replace(/^#/, '')).join(' '),
    p.aiLabel ? 'Made with help from AI.' : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
