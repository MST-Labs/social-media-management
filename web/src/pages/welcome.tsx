import { useState } from 'react';
import { CATALOG } from '../../../server/networks/catalog.ts';
import { api, browserZone, setZone, useAction } from '../api.ts';
import type { Brand } from '../app.tsx';
import { Logo } from '../app.tsx';
import { Btn, Check, NewHeading, Note, Pick, Text, Toasts } from '../ui.tsx';
import { zoneOptions } from '../zones.ts';

const STEPS = ['Your brand', 'Where to practise', 'Who writes'] as const;
const PRACTISE = ['bluesky', 'mastodon', 'instagram', 'youtube', 'linkedin', 'facebook'];

/** Shown once, right after the first password. Nothing is stored before the last step, so going back is always safe. */
export function Welcome() {
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [zone, chooseZone] = useState(browserZone);
  const [nets, setNets] = useState<string[]>(['bluesky']);
  const [engine, setEngine] = useState<'assistant' | 'template'>('template');
  const { run, busy } = useAction();
  const finish = () =>
    run(async () => {
      await api('PATCH', '/settings', { timezone: zone, aiEngine: engine });
      setZone(zone);
      const brand = await api<Brand>('POST', '/brands', { name: name.trim() });
      // The brand exists now, so a practice account that fails is no reason to start again: it can be added later.
      for (const network of nets) await api('POST', '/accounts/simulated', { brandId: brand.id, network });
    }, 'Ready. Write your first practice post.');
  return (
    <main className="gate">
      <form
        className="stack welcome"
        onSubmit={e => {
          e.preventDefault();
          if (!name.trim()) return setStep(0);
          if (step < STEPS.length - 1) setStep(step + 1);
          else void finish();
        }}
      >
        <Logo />
        <h1 className="sr">Set up your installation</h1>
        <p className="soft">
          Step {step + 1} of {STEPS.length}: {STEPS[step]}
        </p>
        <div className="meter" aria-hidden>
          <i style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
        {step === 0 && (
          <>
            <NewHeading>
              <span className="sr">
                Step {step + 1} of {STEPS.length}:{' '}
              </span>
              What do you want to post for?
            </NewHeading>
            <p className="soft">
              A brand is a business, a project or just you. Each brand has its own accounts, files and posts. You can add more later.
            </p>
            <Text label="Name of your brand" required maxLength={80} value={name} onChange={setName} />
            <Pick
              label="Your time zone"
              value={zone}
              onChange={chooseZone}
              options={zoneOptions(zone)}
              hint="All planned times are shown in this zone. You can change it in Settings."
            />
          </>
        )}
        {step === 1 && (
          <>
            <NewHeading>
              <span className="sr">
                Step {step + 1} of {STEPS.length}:{' '}
              </span>
              Practise before you publish
            </NewHeading>
            <p>A practice account behaves like the real network, with its limits and checks, but nothing ever leaves this computer.</p>
            <fieldset className="stack tight">
              <legend>Add practice accounts for</legend>
              {CATALOG.filter(e => PRACTISE.includes(e.network)).map(e => (
                <Check
                  key={e.network}
                  checked={nets.includes(e.network)}
                  onChange={on => setNets(l => (on ? [...l, e.network] : l.filter(x => x !== e.network)))}
                >
                  {e.label}
                </Check>
              ))}
            </fieldset>
            <Note>
              Real accounts come later, on the page Social accounts. Each network has its own official way to give this app permission, and
              you use your own keys.
            </Note>
          </>
        )}
        {step === 2 && (
          <>
            <NewHeading>
              <span className="sr">
                Step {step + 1} of {STEPS.length}:{' '}
              </span>
              Who writes the texts?
            </NewHeading>
            <p>You can always write everything yourself. This choice is only about the optional AI team.</p>
            <Pick
              label="Help with writing"
              value={engine}
              onChange={setEngine}
              options={[
                ['template', 'No AI: I write, the app only makes an outline'],
                ['assistant', 'My own AI assistant, when I ask it'],
              ]}
              hint={
                engine === 'assistant'
                  ? 'Afterwards, open Connect AI to link an assistant that you already use, such as Claude. The app itself never buys or calls a paid AI service.'
                  : 'You can switch at any time in Settings, also to a free AI model on this computer.'
              }
            />
            <Note kind="ok">
              Real publishing is off. Nothing can go public until you connect an account, switch it on in Settings and approve a post.
            </Note>
          </>
        )}
        <div className="row">
          {step > 0 && <Btn onClick={() => setStep(step - 1)}>Back</Btn>}
          <Btn type="submit" tone="main" busy={busy}>
            {step < STEPS.length - 1 ? 'Next' : 'Finish'}
          </Btn>
        </div>
      </form>
      <Toasts />
    </main>
  );
}
