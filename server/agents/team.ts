import { type Actor, AppError, audit, brandOf, type Core, guard, iso, json, missing, system } from '../core.ts';
import { newId, type Row } from '../db.ts';
import { bestHour, learnings } from '../insights.ts';
import { makeCards } from '../media.ts';
import { CATALOG, entry } from '../networks/catalog.ts';
import { checkPost, createPost, submitPost, updatePost } from '../posts.ts';
import { type Opportunity, opportunities, overlap } from '../research.ts';
import { TZ, utcToLocal } from '../time.ts';
import { engine, enqueue, type Kind, type Result } from './ai.ts';

/** Who does what. "tools" is the complete list of things each agent may do. None of them can approve or publish. */
export const TEAM = [
  {
    id: 'manager',
    name: 'Social Media Manager',
    job: 'Plans the work, hands it to the specialists, settles conflicts and checks each result before the next step.',
    tools: ['start and stop a run', 'check results against the agreed format'],
  },
  {
    id: 'research',
    name: 'Trend Research Agent',
    job: 'Counts what your chosen sources are writing about and lists the evidence.',
    tools: ['read sources', 'read topics'],
  },
  {
    id: 'strategy',
    name: 'Content Strategy Agent',
    job: 'Chooses the angle, the audience, the goal and the format.',
    tools: ['read brand', 'read measured lessons', 'ask an AI engine'],
  },
  {
    id: 'copy',
    name: 'Copywriting Agent',
    job: 'Writes the original text and a version for each network.',
    tools: ['read brand', 'ask an AI engine'],
  },
  {
    id: 'production',
    name: 'Image & Video Production Agent',
    job: 'Draws branded graphics or attaches the files you chose.',
    tools: ['read media', 'draw graphics'],
  },
  {
    id: 'quality',
    name: 'Quality and Compliance Agent',
    job: 'Checks usage rights, network limits, forbidden words, AI labels and similarity to the sources.',
    tools: ['save a draft', 'check a draft', 'send a draft for approval'],
  },
  {
    id: 'publishing',
    name: 'Publishing Agent',
    job: 'Waits for your approval, then follows the post until the network confirms it.',
    tools: ['suggest a time', 'read publication results'],
  },
  {
    id: 'analytics',
    name: 'Analytics and Optimisation Agent',
    job: 'Compares measured results and saves lessons for the next run.',
    tools: ['read measured numbers', 'save a lesson'],
  },
] as const;
type AgentId = (typeof TEAM)[number]['id'];
export interface RunConfig {
  topic?: string;
  accountIds?: string[];
  mediaIds?: string[];
  plannedAt?: string;
  evidence?: Opportunity['sources'];
}

const stepsOf = (c: Core, run: string) => c.db.all('SELECT * FROM agent_steps WHERE run_id=? ORDER BY seq', run);
export const runView = (c: Core, r: Row) => ({
  id: r.id,
  brandId: r.brand_id,
  status: r.status,
  message: r.message,
  postId: r.post_id,
  config: json<RunConfig>(r.config),
  startedBy: r.started_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  steps: stepsOf(c, r.id).map(s => ({
    id: s.id,
    agent: s.agent,
    name: TEAM.find(t => t.id === s.agent)!.name,
    status: s.status,
    engine: s.engine,
    input: json<unknown>(s.input),
    output: s.output ? json<unknown>(s.output) : null,
    error: s.error,
    startedAt: s.started_at,
    finishedAt: s.finished_at,
  })),
});
export const listRuns = (c: Core, a: Actor, brandId: string) => {
  brandOf(c, a, brandId);
  return c.db.all('SELECT * FROM agent_runs WHERE brand_id=? ORDER BY created_at DESC LIMIT 30', brandId).map(r => runView(c, r));
};
const runRow = (c: Core, a: Actor, id: string) => {
  const r = c.db.get('SELECT * FROM agent_runs WHERE id=?', id);
  if (!r) throw missing('That run');
  guard(a, 'read', r.brand_id);
  return r;
};
export const getRun = (c: Core, a: Actor, id: string) => runView(c, runRow(c, a, id));
export async function startRun(c: Core, a: Actor, brandId: string, config: RunConfig) {
  brandOf(c, a, brandId, 'draft');
  const id = newId(),
    at = iso(c);
  c.db.insert('agent_runs', {
    id,
    brand_id: brandId,
    status: 'running',
    config: JSON.stringify(config),
    started_by: `${a.kind}:${a.name}`,
    created_at: at,
    updated_at: at,
  });
  audit(c, a, 'team.started', 'run:' + id, brandId, config.topic ?? '');
  await advanceRun(c, id);
  return getRun(c, a, id);
}
export function cancelRun(c: Core, a: Actor, id: string) {
  const r = runRow(c, a, id);
  guard(a, 'draft', r.brand_id);
  if (['finished', 'cancelled', 'failed'].includes(r.status)) throw new AppError(409, 'This run has already ended.');
  c.db.tx(() => {
    c.db.run("UPDATE ai_tasks SET status='cancelled' WHERE status='waiting' AND ref_id IN(SELECT id FROM agent_steps WHERE run_id=?)", id);
    c.db.run("UPDATE agent_steps SET status='cancelled', finished_at=? WHERE run_id=? AND finished_at IS NULL", iso(c), id);
    setRun(c, id, 'cancelled', 'Stopped. Any draft that was already made is kept.');
    audit(c, a, 'team.cancelled', 'run:' + id, r.brand_id);
  });
  return getRun(c, a, id);
}
const setRun = (c: Core, id: string, status: string, message: string) =>
  c.db.run("UPDATE agent_runs SET status=?, message=?, updated_at=? WHERE id=? AND status<>'cancelled'", status, message, iso(c), id);
function begin(c: Core, run: string, agent: AgentId, eng: string, input: unknown, status = 'running'): string {
  const id = newId();
  c.db.insert('agent_steps', {
    id,
    run_id: run,
    seq: stepsOf(c, run).length + 1,
    agent,
    status,
    engine: eng,
    input: JSON.stringify(input),
    started_at: iso(c),
  });
  return id;
}
const end = (c: Core, step: string, output: unknown, status = 'done') =>
  c.db.run('UPDATE agent_steps SET status=?, output=?, finished_at=? WHERE id=?', status, JSON.stringify(output), iso(c), step);

const busy = new Set<string>();
export async function advanceRun(c: Core, id: string): Promise<void> {
  if (busy.has(id)) return;
  busy.add(id);
  try {
    for (let i = 0; i < 20 && (await next(c, id)); i++);
  } catch (e) {
    const m = (e as Error).message;
    c.db.run("UPDATE agent_steps SET status='failed', error=?, finished_at=? WHERE run_id=? AND finished_at IS NULL", m, iso(c), id);
    setRun(c, id, 'failed', m);
  } finally {
    busy.delete(id);
  }
}
/** Does one step. Returns false when the run has to wait or has ended. */
async function next(c: Core, id: string): Promise<boolean> {
  const run = c.db.get('SELECT * FROM agent_runs WHERE id=?', id)!;
  if (['finished', 'failed', 'cancelled'].includes(run.status)) return false;
  // A step without an answer was cut off when the app stopped. It is done again.
  c.db.run(
    "UPDATE agent_steps SET status='failed', error='Interrupted, so this step was done again.', finished_at=? WHERE run_id=? AND status='running' AND output IS NULL",
    iso(c),
    id,
  );
  const me = system('ai-team'),
    cfg = json<RunConfig>(run.config),
    steps = stepsOf(c, id),
    last = steps.at(-1),
    brand = c.db.get('SELECT * FROM brands WHERE id=?', run.brand_id)!,
    out = <T>(agent: AgentId) => {
      const s = steps.filter(x => x.agent === agent && x.output).at(-1);
      return s ? json<T>(s.output) : null;
    };
  const accounts = c.db
    .all('SELECT * FROM accounts WHERE brand_id=? AND removed_at IS NULL AND paused=0', run.brand_id)
    .filter(a => !cfg.accountIds?.length || cfg.accountIds.includes(a.id));

  /** Asks the chosen AI engine, or uses the clearly labelled template. */
  const ask = <K extends Kind>(agent: AgentId, kind: K, input: object, template: () => Result<K>): boolean => {
    const eng = engine(c);
    if (eng === 'template') {
      end(c, begin(c, id, agent, 'template', input), template());
      return true;
    }
    const s = begin(c, id, agent, eng, input, 'waiting_ai');
    enqueue(c, run.brand_id, kind, s, agent, input);
    setRun(
      c,
      id,
      'waiting_ai',
      eng === 'assistant'
        ? 'Waiting for your AI assistant. In Claude Code, say: "Do the waiting Social Media Management tasks".'
        : 'Waiting for the model on this computer.',
    );
    return false;
  };
  if (last?.status === 'waiting_ai') {
    const t = c.db.get('SELECT * FROM ai_tasks WHERE ref_id=? ORDER BY created_at DESC LIMIT 1', last.id);
    if (!t) throw new Error('The AI task is missing.');
    if (t.status === 'waiting') return false;
    if (t.status !== 'done') throw new Error('The AI engine did not deliver a usable result: ' + (t.error ?? 'unknown reason'));
    c.db.update('agent_steps', last.id, { engine: `${last.engine}: ${t.claimed_by}` });
    end(c, last.id, json(t.result));
    setRun(c, id, 'running', '');
    return true;
  }
  if (!last) {
    if (!accounts.length) throw new Error('Add at least one account to this brand first. A simulated account is fine.');
    end(c, begin(c, id, 'manager', 'rules', cfg), {
      plan: TEAM.slice(1).map(t => t.name),
      accounts: accounts.map(a => `${entry(a.network).label} ${a.handle} (${a.mode})`),
    });
    return true;
  }
  if (!out('research')) {
    const s = begin(c, id, 'research', 'rules', { topic: cfg.topic ?? null, days: 7 });
    if (cfg.topic) {
      end(c, s, {
        chosen: {
          topic: cfg.topic,
          observation: cfg.evidence?.length ? 'This topic comes from a source you follow.' : 'You chose this topic yourself.',
          assumption: 'Interest in this topic has not been measured.',
          sources: cfg.evidence ?? [],
        },
        others: [],
      });
      return true;
    }
    const used = new Set(
        c.db
          .all(
            "SELECT s.output FROM agent_steps s JOIN agent_runs r ON r.id=s.run_id WHERE r.brand_id=? AND s.agent='research' AND s.output IS NOT NULL AND s.finished_at>=?",
            run.brand_id,
            new Date(c.now().getTime() - 14 * 864e5).toISOString(),
          )
          .map(x => json<{ chosen?: Opportunity }>(x.output).chosen?.topic),
      ),
      found = opportunities(c, me, run.brand_id).filter(o => !used.has(o.topic));
    if (!found.length) throw new Error('The sources show no new topic. Add sources under Ideas, or start again with your own topic.');
    end(c, s, { chosen: found[0], others: found.slice(1, 4) });
    return true;
  }
  const chosen = out<{ chosen: Opportunity }>('research')!.chosen;
  if (!out('strategy'))
    return ask(
      'strategy',
      'strategy',
      {
        topic: chosen,
        networks: [...new Set(accounts.map(a => a.network))],
        lessons: learnings(c, me, run.brand_id)
          .map(l => l.text)
          .slice(0, 5),
      },
      () => ({
        angle: `What "${chosen.topic}" means for ${brand.audience || 'our customers'}`,
        audience: brand.audience || 'To be decided by you',
        goal: 'To be decided by you',
        format: 'card',
        networks: [],
      }),
    );
  const strategy = out<Result<'strategy'>>('strategy')!,
    wanted = strategy.networks.length ? accounts.filter(a => strategy.networks.includes(a.network)) : accounts,
    chosenAcc = wanted.length ? wanted : accounts;
  const limits = [...new Set(chosenAcc.map(a => a.network as string))].map(n => {
      const e = entry(n);
      return { network: n, maxCharacters: (e.captionWithMedia ?? e.maxText) - 60 };
    }),
    copies = steps.filter(s => s.agent === 'copy');
  const template = (): Result<'copy'> => ({
    title: chosen.topic.slice(0, 90),
    body: `[Template, not written by AI. Replace the parts in brackets.]\n\n[One sentence that says why "${chosen.topic}" matters to ${brand.audience || 'your audience'}]\n\n[One useful tip from ${brand.name}]\n\n[A question to your readers]`,
    hashtags: json<string[]>(brand.hashtags).slice(0, 5),
    variants: [],
    slides: [{ heading: chosen.topic.slice(0, 110), text: '' }],
  });
  if (!copies.length) return ask('copy', 'copy', { topic: chosen, strategy, limits }, template);
  const copy = out<Result<'copy'>>('copy')!,
    lastCopySeq = copies.at(-1)!.seq as number,
    after = (a: AgentId) => steps.find(s => s.agent === a && s.seq > lastCopySeq && s.output);
  if (!after('production')) {
    const s = begin(c, id, 'production', 'rules', { format: strategy.format, slides: copy.slides, chosenFiles: cfg.mediaIds ?? [] });
    let mediaIds = cfg.mediaIds ?? [];
    if (!mediaIds.length && strategy.format !== 'text') {
      const slides = copy.slides.length ? copy.slides : [{ heading: copy.title }],
        cap = Math.min(...chosenAcc.map(a => entry(a.network).maxImages).filter(n => n > 0), 10);
      mediaIds = (await makeCards(c, me, run.brand_id, slides.slice(0, strategy.format === 'card' ? 1 : cap))).map(m => m.id);
    }
    end(c, s, {
      mediaIds,
      note: cfg.mediaIds?.length ? 'Used the files you chose.' : mediaIds.length ? 'Drew graphics from the text.' : 'Text only.',
    });
    return true;
  }
  if (!after('quality')) {
    const mediaIds = json<{ mediaIds: string[] }>(after('production')!.output).mediaIds,
      ai = !copies.at(-1)!.engine.startsWith('template'),
      s = begin(c, id, 'quality', 'rules', { title: copy.title });
    // From the moment somebody else touched the draft, it is theirs. The team never writes over it.
    if (run.post_id) {
      const mine = c.db.get('SELECT status FROM posts WHERE id=?', run.post_id);
      if (!mine) {
        end(c, s, { note: 'The draft was deleted.' });
        setRun(c, id, 'finished', 'The draft was deleted, so the run stopped.');
        return false;
      }
      if (mine.status !== 'draft' || c.db.get("SELECT 1 x FROM audit WHERE entity=? AND actor<>'system:ai-team'", 'post:' + run.post_id)) {
        end(c, s, { postId: run.post_id, note: 'You changed this post yourself, so the second version of the team was not used.' });
        return true;
      }
    }
    const h = bestHour(c, run.brand_id),
      day = Temporal.Instant.fromEpochMilliseconds(c.now().getTime()).toZonedDateTimeISO(TZ).toPlainDate().add({ days: 1 }).toString();
    const variants = copy.variants.filter(v => CATALOG.some(e => e.network === v.network)),
      post = {
        title: copy.title,
        body: copy.body,
        hashtags: copy.hashtags,
        aiAssisted: ai,
        aiLabel: ai,
        format: strategy.format,
        mediaIds,
        plannedAt: cfg.plannedAt ?? `${day}T${h ?? '09:00'}`,
        sources: chosen.sources.map(x => ({ title: x.title, url: x.url })),
        targets: chosenAcc.map(a => ({ accountId: a.id as string, text: variants.find(v => v.network === a.network)?.text ?? null })),
      };
    const saved = run.post_id ? updatePost(c, me, run.post_id, post) : createPost(c, me, run.brand_id, { ...post, origin: 'ai_team' });
    c.db.update('agent_runs', id, { post_id: saved.id });
    const r = checkPost(c, me, saved.id),
      srcText = c.db
        .all(
          'SELECT i.title, i.summary FROM source_items i JOIN sources x ON x.id=i.source_id WHERE x.brand_id=? AND i.url IN(SELECT value FROM json_each(?))',
          run.brand_id,
          JSON.stringify(chosen.sources.map(x => x.url)),
        )
        .map(x => x.title + '. ' + x.summary),
      similar = Math.round(overlap([copy.body, ...variants.map(v => v.text)].join('\n'), srcText) * 100);
    const problems = [
      ...r.issues.filter(i => i.level === 'error').map(i => i.message),
      ...(similar > 15 ? [`${similar}% of the text matches the sources. Write it in your own words.`] : []),
    ];
    end(
      c,
      s,
      {
        postId: saved.id,
        similarToSourcesPercent: similar,
        problems,
        warnings: r.issues.filter(i => i.level === 'warning').map(i => i.message),
        timeSuggestion: h ? 'Based on your measured results.' : 'A starting guess. There are not enough measured posts yet.',
      },
      problems.length ? 'problems' : 'done',
    );
    if (!problems.length) {
      submitPost(c, me, saved.id);
      return true;
    }
    // Questions that only the owner can answer are not sent back to the copywriter.
    const fixable = problems.length > r.issues.filter(i => ['yt_kids', 'yt_ai', 'yt_paid', 'yt_first_private'].includes(i.code)).length;
    if (ai && fixable && copies.length < 2) {
      end(c, begin(c, id, 'manager', 'rules', { problems }), { decision: 'Sent back to the Copywriting Agent once.' });
      return ask('copy', 'copy', { topic: chosen, strategy, limits, previous: copy, feedback: problems }, template);
    }
    setRun(
      c,
      id,
      'needs_you',
      copies.at(-1)!.engine.startsWith('template')
        ? 'An outline is ready. Fill in the parts in brackets, then send it for approval.'
        : 'The draft still has problems. Open it, fix them and send it for approval.',
    );
    return true;
  }
  const post = c.db.get('SELECT * FROM posts WHERE id=?', run.post_id);
  if (!post) {
    setRun(c, id, 'finished', 'The draft was deleted, so the run stopped.');
    return false;
  }
  const pub = steps.find(s => s.agent === 'publishing');
  if (!pub) {
    begin(c, id, 'publishing', 'rules', { postId: post.id, suggestedTime: post.planned_at && utcToLocal(post.planned_at) }, 'waiting');
    return true;
  }
  if (!pub.output) {
    const wait: Record<string, [string, string]> = {
      draft: [
        'needs_you',
        post.review_note
          ? 'You sent this back: ' + post.review_note
          : run.status === 'needs_you'
            ? run.message
            : 'The post is a draft. Finish it and send it for approval.',
      ],
      in_review: ['waiting_approval', 'Waiting for your approval.'],
      approved: ['waiting_schedule', 'Approved. Choose a time to publish.'],
      scheduled: ['scheduled', 'On the calendar.'],
      publishing: ['scheduled', 'Being sent.'],
      needs_check: ['needs_you', 'A post needs your check.'],
    };
    const w = wait[post.status];
    if (w) {
      if (run.status !== w[0] || run.message !== w[1]) setRun(c, id, ...w);
      return false;
    }
    const ts = c.db.all(
      'SELECT a.network, t.status, t.simulated, t.remote_id, t.url, t.confirmed_at, t.error FROM post_targets t JOIN accounts a ON a.id=t.account_id WHERE t.post_id=?',
      post.id,
    );
    end(
      c,
      pub.id,
      {
        result: post.status,
        accounts: ts.map(t => ({
          network: entry(t.network).label,
          status: t.status,
          simulated: !!t.simulated,
          postNumber: t.remote_id,
          url: t.url,
          confirmedByNetwork: !!t.confirmed_at,
          error: t.error,
        })),
      },
      post.status === 'published' ? 'done' : 'problems',
    );
    return true;
  }
  const real = c.db.all("SELECT * FROM post_targets WHERE post_id=? AND simulated=0 AND status='published'", post.id);
  if (!real.length) {
    end(c, begin(c, id, 'analytics', 'rules', { postId: post.id }), {
      measured: false,
      reason: 'Nothing was really published (simulated or failed), so there is nothing to measure.',
    });
    setRun(c, id, 'finished', 'Finished as a practice run. Nothing was really published.');
    return false;
  }
  const m = c.db.all(
      `SELECT name, value, measured_at, source FROM metrics WHERE target_id IN(SELECT id FROM post_targets WHERE post_id=?) AND measured_at>=? ORDER BY rowid DESC LIMIT 20`,
      post.id,
      new Date(Date.parse(real[0]!.published_at) + 864e5).toISOString(),
    ),
    old = c.now().getTime() - Date.parse(real[0]!.published_at) > 7 * 864e5;
  if (!m.length && !old) {
    if (run.status !== 'measuring')
      setRun(
        c,
        id,
        'measuring',
        c.db.get("SELECT 1 x FROM automations WHERE brand_id=? AND kind='metrics' AND enabled=1", run.brand_id)
          ? 'Published. Results are read after one day.'
          : 'Published. To get the numbers, add the automation "Read real results".',
      );
    return false;
  }
  end(
    c,
    begin(c, id, 'analytics', 'rules', { postId: post.id }),
    m.length
      ? { measured: true, numbers: m }
      : {
          measured: false,
          reason:
            'No numbers were saved within 7 days. The app reads them only with the automation "Read real results", and not every network gives them.',
        },
  );
  setRun(c, id, 'finished', 'Finished.');
  return false;
}
export async function teamTick(c: Core) {
  for (const r of c.db.all("SELECT id FROM agent_runs WHERE status NOT IN('finished','failed','cancelled') ORDER BY created_at"))
    await advanceRun(c, r.id);
}
