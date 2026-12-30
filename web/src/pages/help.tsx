import { Head, STATUS, Status } from '../ui.tsx';

const WORDS = [
  ['Practice account', 'An account that exists only in this app. Use it to try things. Nothing is published.'],
  ['Approve', 'You say yes to exactly this text and these files. If anything changes afterwards, the app asks you again.'],
  ['API', 'The official door through which one program talks to another. The app uses only official doors of the networks.'],
  ['App password', 'A separate password that you make for one app. You can cancel it without changing your own password.'],
  ['MCP', 'A standard that lets AI assistants such as Claude use other apps, with only the permissions you give.'],
  ['Alt text', 'A description of a picture for people who cannot see it.'],
  ['Hashtag', 'A word with # in front, so people can find posts about that topic.'],
  ['Carousel', 'One post with several pictures that people swipe through.'],
  ['Evergreen', 'A post that stays true for a long time, so you can use it again later.'],
  ['RSS feed', 'A list of new articles that a website publishes for other programs to read.'],
  ['Reactions', 'Likes, comments, shares and quotes added together. Also called engagement.'],
  ['Aspect ratio', 'The shape of a picture: 1:1 is square, 9:16 fills a phone screen.'],
] as const;
export default function Help() {
  return (
    <div className="stack">
      <Head title="Help" />
      <div className="two even">
        <section className="panel">
          <h2>From idea to post</h2>
          <ol>
            <li>
              Press <a href="#/create">Create</a> and write your text.
            </li>
            <li>Choose pictures from the library and tick the accounts.</li>
            <li>Press "Check and approve". The app shows what must be fixed.</li>
            <li>Look at the preview, pick a date and press "Approve and schedule".</li>
            <li>Leave Social Media Management open. At the chosen time it sends the post and shows the answer of the network.</li>
          </ol>
        </section>
        <section className="panel">
          <h2>When the computer is off</h2>
          <p>
            Social Media Management runs on this computer. If the computer sleeps or is off at the planned time, the post waits. If it is
            more than 30 minutes late, the app does not send it by itself: it is marked "Missed" and you choose what to do. To publish day
            and night, the app must run on a computer that is always on.
          </p>
        </section>
        <section className="panel">
          <h2>Many posts at once</h2>
          <p>
            Set your usual <a href="#/calendar">posting times</a> on the Calendar page. Then write your posts in Excel and add them on{' '}
            <a href="#/import">Add many posts</a>. The app plans them on the free times, and you approve each one.
          </p>
        </section>
        <section className="panel">
          <h2>Know when something happens</h2>
          <p>
            On <a href="#/notify">Notifications</a> you connect your phone, so you hear when a post waits for you, went out or had a
            problem. This works while Social Media Management is open on the computer.
          </p>
        </section>
        <section className="panel">
          <h2>Forgotten password</h2>
          <p>
            On the computer, open the folder of Social Media Management and double-click "Reset password". On macOS and Linux, run npm run
            password in that folder. Type a new password twice. Nothing appears while you type, that is normal.
          </p>
        </section>
        <section className="panel">
          <h2>What each status means</h2>
          <ul className="list">
            {Object.keys(STATUS).map(k => (
              <li key={k}>
                <Status s={k} /> {STATUS[k]!.help}
              </li>
            ))}
          </ul>
        </section>
        <section className="panel">
          <h2>Words explained</h2>
          <dl>
            {WORDS.map(([k, v]) => (
              <div key={k} style={{ padding: '8px 0', borderTop: '1px solid var(--line)' }}>
                <dt>
                  <b>{k}</b>
                </dt>
                <dd style={{ margin: 0 }}>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </div>
  );
}
