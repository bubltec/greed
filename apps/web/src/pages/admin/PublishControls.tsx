import { hasEdits, isWaiting, type Revisable } from '@greed/domain';
import { useState } from 'react';
import { DraftFlag, ErrorBox, StateFlag } from '../../components/bits';
import { api } from '../../lib/api';
import type { ItemType, TopicView } from '../../lib/types';
import { itemsOn } from './EditsReview';

/** Status line and publish/unpublish buttons for a whole topic. */
export function TopicPublishBar({ view, onChange }: { view: TopicView; onChange: (v: TopicView) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const isDraft = view.topic.status === 'draft';
  const waiting = itemsOn(view).map((e) => e.item).filter((i) => isWaiting(i) && (i !== view.topic || !isDraft));
  const edits = waiting.filter(hasEdits).length;
  const counts = [count(waiting.length - edits, 'draft item'), count(edits, 'edit')].filter(Boolean).join(' and ');

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      onChange(await api.topic(view.topic.id, true));
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`panel flex flex-col gap-3 p-4 ${isDraft ? 'border-bolt' : ''}`}>
      <div className="flex flex-wrap items-center gap-3">
        {isDraft ? (
          <DraftFlag />
        ) : (
          <span className="pixel border-2 border-sky px-1.5 py-0.5 text-[0.5rem] text-sky">Published</span>
        )}
        <span className="text-sm text-steel">
          {isDraft ? 'Only editors can see this entry.' : 'Live on the site.'}
          {counts && ` ${counts} waiting.`}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <a className="btn btn-ghost" href={`/t/${view.topic.id}?preview=1`} target="_blank" rel="noreferrer">
            Preview
          </a>
          {(isDraft || waiting.length > 0) && (
            <>
              <button className="btn" disabled={busy} onClick={() => run(() => api.publishTopic(view.topic.id))}>
                {isDraft ? 'Publish entry' : 'Publish changes'}
              </button>
              <button
                className="btn btn-ghost"
                disabled={busy}
                title="Also publish linked entries that are still drafts, and their sources, so these connections can go live"
                onClick={() => run(() => api.publishTopic(view.topic.id, { includeLinked: true }))}
              >
                Publish with connections
              </button>
            </>
          )}
          {!isDraft && (
            <button
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => run(() => api.setStatus('draft', [{ type: 'topic', id: view.topic.id }]))}
            >
              Unpublish
            </button>
          )}
        </div>
      </div>
      {error && <ErrorBox error={error} />}
    </div>
  );
}

const count = (n: number, noun: string) => (n ? `${n} ${noun}${n === 1 ? '' : 's'}` : '');

/** Inline marker for a draft or a waiting edit with a one-click publish, for a single source, perspective or link. */
export function ItemStatus({
  type,
  item,
  onChanged,
}: {
  type: ItemType;
  item: Revisable & { id: string };
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  if (!isWaiting(item)) return null;
  return (
    <span className="inline-flex items-center gap-1.5">
      <StateFlag item={item} small />
      <button
        className="text-xs text-bolt underline"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          api
            .setStatus('published', [{ type, id: item.id }])
            .then(onChanged)
            .finally(() => setBusy(false));
        }}
      >
        publish
      </button>
    </span>
  );
}
