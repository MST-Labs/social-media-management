import { useState } from 'react';
import { go, q, useApi, useRoute } from '../api.ts';
import type { Brand } from '../app.tsx';
import type { Post } from '../types.ts';
import { Btn, Empty, Head, Load, Note, Pick, Text } from '../ui.tsx';
import { PostRow } from './home.tsx';
import { ApproveDialog } from './post.tsx';

const SHOW = {
  in_review: ['Waiting for approval', 'in_review'],
  draft: ['Drafts', 'draft'],
  scheduled: ['Approved and scheduled', 'approved,scheduled,publishing'],
  failed: ['Failed or needs a check', 'failed,needs_check,partly_published'],
  published: ['Published', 'published,partly_published'],
  closed: ['Closed, not sent', 'closed'],
  all: ['All posts', undefined],
} as const;
type Show = keyof typeof SHOW;
/** What needs you first comes first. Posts without a date come last. */
const soonest = (l: Post[]) => {
  const at = (p: Post) => p.scheduledLocal ?? p.plannedLocal ?? '9';
  return [...l].sort((a, b) => at(a).localeCompare(at(b)));
};
export default function Posts({ brand }: { brand: Brand }) {
  const r = useRoute(),
    raw = r.query.get('show') as Show | null,
    show: Show = raw && raw in SHOW ? raw : 'in_review',
    [search, setSearch] = useState(''),
    posts = useApi<Post[]>('/posts' + q({ brandId: brand.id, status: SHOW[show][1], search, limit: '500' }), 20_000),
    [ok, setOk] = useState<Post | null>(null);
  return (
    <div className="stack">
      <Head title="Posts and approvals" about="Nothing goes out before you approve it here.">
        <Btn onClick={() => go('import')}>Add many posts</Btn>
        <Btn tone="main" onClick={() => go('create')}>
          Write a post
        </Btn>
      </Head>
      <div className="pair">
        <Pick
          label="Show"
          value={show}
          onChange={v => go('posts?show=' + v)}
          options={(Object.keys(SHOW) as Show[]).map(k => [k, SHOW[k][0]] as const)}
        />
        <Text label="Search" type="search" value={search} onChange={setSearch} />
      </div>
      <Load from={posts}>
        {l =>
          l.length ? (
            <section className="panel">
              {l.length === 500 && <Note kind="warn">Only 500 posts are shown. Use Search to find the others.</Note>}
              <ul className="list">
                {(['in_review', 'scheduled'].includes(show) ? soonest(l) : l).map(p =>
                  show === 'in_review' ? (
                    <li key={p.id}>
                      <ul className="list">
                        <PostRow p={p} />
                      </ul>
                      <p className="soft" style={{ margin: '6px 0 10px 62px' }}>
                        {p.body.slice(0, 180)}
                        {p.body.length > 180 ? '…' : ''}
                      </p>
                      <div className="row" style={{ marginLeft: 62 }}>
                        <Btn tone="main" onClick={() => setOk(p)}>
                          Review and approve
                        </Btn>
                        <a className="btn" href={'#/edit/' + p.id}>
                          Edit
                        </a>
                      </div>
                    </li>
                  ) : (
                    <PostRow key={p.id} p={p} />
                  ),
                )}
              </ul>
            </section>
          ) : (
            <Empty action={<Btn onClick={() => go('create')}>Write a post</Btn>}>
              {search
                ? 'No post matches your search.'
                : show === 'in_review'
                  ? 'Nothing is waiting for your approval.'
                  : 'There are no posts here yet.'}
            </Empty>
          )
        }
      </Load>
      {ok && <ApproveDialog post={ok} onClose={() => setOk(null)} onDone={() => {}} />}
    </div>
  );
}
