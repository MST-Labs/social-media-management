import { useState } from 'react';
import { api, REPO, setZone, useAction, useApi } from '../api.ts';
import type { SettingsData } from '../types.ts';
import { Btn, Dialog, Head, Load, Note, Pick, Text } from '../ui.tsx';
import { zoneOptions } from '../zones.ts';
export default function SettingsPage() {
  const s = useApi<SettingsData>('/settings');
  return (
    <div className="stack">
      <Head title="Settings" />
      <Load from={s}>{d => <Form key={JSON.stringify([d.aiEngine, d.localModelUrl, d.localModel, d.timezone])} d={d} />}</Load>
    </div>
  );
}
function Form({ d }: { d: SettingsData }) {
  const { run, busy } = useAction(),
    [ask, setAsk] = useState(false),
    [engine, setEngine] = useState(d.aiEngine),
    [url, setUrl] = useState(d.localModelUrl),
    [model, setModel] = useState(d.localModel),
    [tz, setTz] = useState(d.timezone),
    save = (b: Partial<SettingsData>, done: string) => run(() => api('PATCH', '/settings', b), done);
  return (
    <>
      <div className="two even">
        <section className="panel stack tight">
          <h2>Real publishing</h2>
          <p>
            {d.livePublishing ? <span className="tag ok">On</span> : <span className="tag warn">Off</span>}{' '}
            {d.livePublishing
              ? 'Approved posts for real accounts are published at their time.'
              : 'Only practice accounts work. Posts for real accounts cannot be scheduled.'}
          </p>
          <div>
            {d.livePublishing ? (
              <Btn busy={busy} onClick={() => save({ livePublishing: false }, 'Real publishing is off.')}>
                Turn off
              </Btn>
            ) : (
              <Btn onClick={() => setAsk(true)}>Turn on</Btn>
            )}
          </div>
        </section>
        <section className="panel stack tight">
          <h2>Pause everything</h2>
          <p>
            {d.paused ? <span className="tag warn">Paused</span> : <span className="tag ok">Running</span>}{' '}
            {d.paused ? 'No post goes out, real or practice.' : 'Use this if something looks wrong. Nothing is lost.'}
          </p>
          <p className="soft">Posts that are more than 30 minutes late are held back, so you can choose a new time.</p>
          <div>
            <Btn
              busy={busy}
              tone={d.paused ? 'main' : 'danger'}
              onClick={() => save({ paused: !d.paused }, d.paused ? 'Publishing continues.' : 'Publishing is paused.')}
            >
              {d.paused ? 'Continue' : 'Pause all publishing'}
            </Btn>
          </div>
        </section>
      </div>
      <section className="panel stack">
        <h2>Who writes the texts?</h2>
        <Pick
          label="AI engine"
          value={engine}
          onChange={setEngine}
          options={[
            ['assistant', 'My own AI assistant, when I ask it (recommended)'],
            ['local', 'A free AI model on this computer'],
            ['template', 'No AI: only make an outline'],
          ]}
        />
        {engine === 'assistant' && (
          <p className="soft">
            Works with Claude and other assistants you connect. Your subscription is for use by you, so the app never runs it by itself in
            the background.
          </p>
        )}
        {engine === 'local' && (
          <>
            <Note>
              This needs a program such as Ollama or LM Studio, which you install yourself. With 8 GB of memory only small models fit, and
              their texts are weaker.
            </Note>
            <div className="two even">
              <Text
                label="Address of the model"
                value={url}
                onChange={setUrl}
                hint="Only an address on this computer is accepted. That is free, unless the program there passes your texts on to a paid service, so check its settings."
              />
              <Text label="Name of the model" value={model} onChange={setModel} />
            </div>
          </>
        )}
        <div>
          <Btn
            tone="main"
            busy={busy}
            onClick={() => save({ aiEngine: engine, ...(engine === 'local' ? { localModelUrl: url, localModel: model } : {}) }, 'Saved.')}
          >
            Save
          </Btn>
        </div>
      </section>
      <section className="panel stack">
        <h2>Time zone</h2>
        <Pick
          label="All times are shown in"
          value={tz}
          onChange={setTz}
          options={zoneOptions(tz)}
          hint="Posts that are already planned keep their exact moment, so their clock time changes with the zone. Repeats and posting times follow the new zone."
        />
        <div>
          <Btn
            busy={busy}
            onClick={() =>
              run(async () => {
                await api('PATCH', '/settings', { timezone: tz });
                setZone(tz);
              }, 'Time zone saved.')
            }
          >
            Save time zone
          </Btn>
        </div>
      </section>
      <section className="panel stack tight">
        <h2>Your data</h2>
        <p>Everything is stored on this computer in this folder:</p>
        <pre>{d.dataFolder}</pre>
        <p>
          Newest daily backup: <b>{d.lastBackup ?? 'none yet'}</b>. The app copies its texts, planning and history every day and keeps seven
          copies in the folder daily-backups. Pictures and videos are not in it.
        </p>
        <p>
          To protect yourself against a broken disk, make a complete copy with pictures now and then: double-click "Back up" in the app
          folder (macOS and Linux: npm run backup). It is stored here:
        </p>
        <pre>{d.backupFolder}</pre>
        <p>Copy that folder to another disk or a USB stick.</p>
        <p className="soft">
          Saved sign-ins of social accounts are encrypted. On Windows they open only for your own Windows user on this computer; on another
          computer you connect the accounts again.
        </p>
        <p className="soft">
          Forgotten your password? Double-click "Reset password" in the app folder (macOS and Linux: npm run password).
        </p>
      </section>
      <section className="panel stack tight">
        <h2>About</h2>
        <p>
          Social Media Management {d.version}, published by MST-Services. Free software under the AGPL-3.0-or-later licence, without any
          warranty.
        </p>
        <p>
          <a href={REPO} target="_blank" rel="noreferrer">
            Source code, guides and updates
          </a>
        </p>
      </section>
      {ask && (
        <Dialog title="Turn on real publishing?" onClose={() => setAsk(false)}>
          <p>
            Posts that you approve for a real account will become public at their planned time. Nothing that is already approved goes out
            without a time you chose.
          </p>
          <div className="row">
            <Btn
              tone="main"
              busy={busy}
              onClick={() => save({ livePublishing: true }, 'Real publishing is on.').then(ok => ok && setAsk(false))}
            >
              Yes, turn on
            </Btn>
            <Btn onClick={() => setAsk(false)}>Keep it off</Btn>
          </div>
        </Dialog>
      )}
    </>
  );
}
