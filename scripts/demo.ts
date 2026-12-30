// Fills an empty practice copy with invented example data, to look around or to make screenshots: npm run demo
// Every account is a practice account, so nothing in here can ever be published.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { addAutomation } from '../server/automations.ts';
import { addSimulated, createBrand } from '../server/brands.ts';
import { createCore, OWNER, setSetting } from '../server/core.ts';
import { newId } from '../server/db.ts';
import { appDir, privateDir } from '../server/env.ts';
import { makeCards, updateMedia } from '../server/media.ts';
import { approvePost, createPost, submitPost } from '../server/posts.ts';
import { publishTick } from '../server/publisher.ts';
import { addIdea } from '../server/research.ts';
import { localToUtc, setZone, utcToLocal } from '../server/time.ts';
import { hashPassword, Vault } from '../server/vault.ts';

const dir = join(appDir, 'test-output', 'demo', 'data');
if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
privateDir(dir);
let shift = 0;
const c = createCore({ dataDir: dir, vault: Vault.load(dir), adapters: {}, now: () => new Date(Date.now() + shift) });
const PASSWORD = 'only-for-testing-123';
c.db.insert('owner', { id: 1, name: 'owner', pass_hash: hashPassword(PASSWORD), created_at: c.now().toISOString() });
setSetting(c, 'ai_engine', 'template');
setSetting(c, 'timezone', 'Europe/London');
setZone('Europe/London');

const brand = createBrand(c, OWNER, {
  name: 'Willow Street Bakery',
  about: 'An invented neighbourhood bakery for this demo. Sourdough bread, seasonal cakes and a small coffee corner.',
  audience: 'People who live or work nearby and like good bread.',
  voice: 'Warm, short and concrete. No big claims.',
  pillars: ['fresh bread', 'behind the counter', 'seasonal cakes', 'opening hours'],
  bannedWords: ['best in town'],
  hashtags: ['sourdough', 'bakery'],
  colors: { bg: '#3B2417', text: '#FFF6E9', accent: '#F2B25C' },
  slots: [1, 3, 5].map(day => ({ day, time: '09:00' })),
});
const bluesky = addSimulated(c, OWNER, brand.id, 'bluesky', '@willow.example').id;
const mastodon = addSimulated(c, OWNER, brand.id, 'mastodon', '@willow@social.example').id;
const instagram = addSimulated(c, OWNER, brand.id, 'instagram', '@willowstreet.example').id;

const cards = await makeCards(c, OWNER, brand.id, [
  { heading: 'Three days for one loaf', text: 'Flour, water, salt and time. Nothing else.' },
  { heading: 'Pear and almond cake', text: 'In the shop until the pears are gone.' },
  { heading: 'Open on Sunday', text: 'From nine to one. The coffee is on.' },
]);
const names = ['Sourdough card', 'Pear cake card', 'Sunday card'];
cards.forEach((m, i) =>
  updateMedia(c, OWNER, m.id, { name: names[i], alt: `Demo graphic: ${names[i]}`, rights: 'owned', category: 'Graphics', tags: ['demo'] }),
);

const DAY = 864e5;
const at = (days: number, time: string) => `${utcToLocal(new Date(c.now().getTime() + days * DAY).toISOString()).slice(0, 10)}T${time}`;
const post = (title: string, body: string, accounts: string[], media: number[] = []) =>
  createPost(c, OWNER, brand.id, {
    title,
    body,
    targets: accounts.map(accountId => ({ accountId })),
    mediaIds: media.map(i => cards[i]!.id),
  });

// Two practice posts that already went out, a few days ago on the clock of this script.
shift = -4 * DAY;
const past = [
  post(
    'Why our bread needs three days',
    'Our sourdough rests for two nights before it sees the oven. That is where the taste comes from.',
    [bluesky, mastodon],
    [0],
  ),
  post('New opening hours', 'From this week we open at 7:30, so you can take a warm roll to work.', [bluesky]),
];
for (const [i, p] of past.entries()) approvePost(c, OWNER, p.id, { scheduleAt: at(1 + i, '09:00') });
for (const p of past) {
  const due = c.db.get('SELECT scheduled_at t FROM posts WHERE id=?', p.id)!.t as string;
  shift = Date.parse(due) + 60e3 - Date.now();
  await publishTick(c);
}
shift = 0;

approvePost(
  c,
  OWNER,
  post('Sunday opening', 'Slow Sunday? We are open from nine to one, and the coffee is on.', [bluesky, instagram], [2]).id,
  { scheduleAt: at(1, '09:00') },
);
approvePost(
  c,
  OWNER,
  post(
    'Pear and almond cake',
    'The pears from the market are ripe. Pear and almond cake is back until they are gone.',
    [bluesky, mastodon, instagram],
    [1],
  ).id,
  { scheduleAt: at(3, '12:00') },
);
approvePost(
  c,
  OWNER,
  post('Bread course', 'In February we teach eight people to bake their first loaf. Tell us at the counter if you want to join.', [
    mastodon,
  ]).id,
  { scheduleAt: at(5, '17:30') },
);
submitPost(
  c,
  OWNER,
  post(
    'What to do with old bread',
    'Do not throw away yesterday’s loaf. Cut it in cubes, add oil and salt, ten minutes in the oven: croutons.',
    [bluesky, mastodon],
    [0],
  ).id,
);
post('Meet the baker', 'Who is up at four in the morning for your bread? A short portrait for next week.', [instagram]);

const campaign = newId();
c.db.insert('campaigns', {
  id: campaign,
  brand_id: brand.id,
  name: 'Winter bread course',
  goal: 'Fill eight places',
  created_at: c.now().toISOString(),
});
c.db.insert('templates', {
  id: newId(),
  brand_id: brand.id,
  name: 'Cake of the week',
  body: 'This week: {cake}. In the shop from {day}.',
  created_at: c.now().toISOString(),
});
addIdea(c, OWNER, brand.id, {
  title: 'How a starter survives a holiday',
  angle: 'Three practical steps for home bakers',
  assumption: 'Customers often ask about this. Not measured.',
});
addIdea(c, OWNER, brand.id, { title: 'The sound of a good crust', angle: 'A ten second video of cooling bread' });
addAutomation(c, OWNER, brand.id, 'evergreen', 'Offer an older post again', { type: 'daily', time: '10:00', days: [1] });

console.log(
  `\nDemo data is ready. Everything in it is invented, and all accounts are practice accounts.\nPassword: ${PASSWORD}\nToday: ${utcToLocal(localToUtc(at(0, '12:00'))).slice(0, 10)}\n`,
);
c.db.close();
