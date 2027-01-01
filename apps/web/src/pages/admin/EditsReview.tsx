import { childrenOf, compareToLive, CONTENT_TRAITS, type EditChange, hasEdits, splitChange } from '@greed/domain';
import { useState } from 'react';
import { ErrorBox, SectionTitle } from '../../components/bits';
import { api } from '../../lib/api';
import { TYPE_LABEL } from '../../lib/labels';
import type { ItemType, TopicView } from '../../lib/types';

type Entry = { type: ItemType; item: ReturnType<typeof childrenOf>[number]['item'] };

/** The topic, everything on it and its links: whatever publishing it can take live. */
export const itemsOn = (view: TopicView): Entry[] => [
  { type: 'topic', item: view.topic },
  ...childrenOf(view),
  ...view.related.map((r): Entry => ({ type: 'relation', item: r.relation })),
];

/** Every edit waiting on an entry, each beside the live version, with its own publish and discard. */
export function EditsReview({
  view,
  onChange,
  onDiscard,
}: {
  view: TopicView;
  onChange: (v: TopicView) => void;
  /** Told what was discarded once `onChange` has the live version back, so a form still holding that edit can let go of it. */
  onDiscard: (type: ItemType) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState<string>();
  const [error, setError] = useState<Error>();
  const edited = itemsOn(view).filter(({ item }) => hasEdits(item));
  if (!edited.length) return null;

  const names = new Map([[view.topic.id, view.topic.title], ...view.references.map((r) => [r.id, r.label] as const), ...view.related.map((r) => [r.other.id, r.other.title] as const)]);
  const run = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      onChange(await api.topic(view.topic.id, true));
      after?.();
    } catch (err) {
      setError(err as Error);
    } finally {
      setBusy(false);
      setArmed(undefined);
    }
  };

  return (
    <section className="panel border-bolt p-4">
      <SectionTitle right={<span className="pixel text-[0.5625rem] text-bolt">{edited.length}</span>}>Edits waiting</SectionTitle>
      <p className="mb-4 text-sm text-steel">Readers still see the live version. Publish an edit to replace it, or discard the edit.</p>
      {error && <ErrorBox error={error} />}
      <ul className="flex flex-col gap-6">
        {edited.map(({ type, item }) => (
          <li key={`${type}:${item.id}`} className="border-l-2 border-bolt pl-3">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="pixel text-[0.4375rem] text-bolt">{TYPE_LABEL[type]}</span>
              <strong className="min-w-0 flex-1">{CONTENT_TRAITS[type].label(item, (id) => names.get(id) ?? id)}</strong>
              <button className="text-xs text-bolt underline" disabled={busy} onClick={() => run(() => api.setStatus('published', [{ type, id: item.id }]))}>
                publish
              </button>
              <button
                className="text-xs text-hurt underline"
                disabled={busy}
                onBlur={() => setArmed(undefined)}
                onClick={() =>
                  armed === item.id
                    ? run(() => api.discard(type, item.id), () => onDiscard(type))
                    : setArmed(item.id)
                }
              >
                {armed === item.id ? 'confirm discard' : 'discard'}
              </button>
            </div>
            <dl className="flex flex-col gap-3">
              {compareToLive(item).map((change, i) => (
                <Change key={i} change={change} names={names} />
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Change({ change, names }: { change: EditChange; names: Map<string, string> }) {
  const { before, live, edited, after } = splitChange(plain(change.live, names), plain(change.edited, names));
  const side = (title: string, missing: boolean, text: string, tone: string) => (
    <div className="min-w-0 border border-deep p-2">
      <p className="label mb-1">{title}</p>
      <p className="text-sm break-words whitespace-pre-line text-snow">
        {missing ? (
          <span className="text-slate">{title === 'Live now' ? 'Not there yet' : 'Removed'}</span>
        ) : (
          <>
            {nearEnd(before)}
            {text && <mark className={`bg-transparent underline decoration-2 underline-offset-2 ${tone}`}>{text}</mark>}
            {nearStart(after)}
          </>
        )}
      </p>
    </div>
  );
  return (
    <div>
      <dt className="mb-1 text-xs text-steel">{fieldName(change.field)}</dt>
      <dd className="grid gap-2 sm:grid-cols-2">
        {side('Live now', change.live === undefined, live, 'text-hurt')}
        {side('Edited', change.edited === undefined, edited, 'text-bolt')}
      </dd>
    </div>
  );
}

/** Shared text is context, so a long stretch of it is cut. */
const CONTEXT = 240;
const nearEnd = (s: string) => (s.length > CONTEXT ? `…${s.slice(-CONTEXT)}` : s);
const nearStart = (s: string) => (s.length > CONTEXT ? `${s.slice(0, CONTEXT)}…` : s);

const FIELD: Record<string, string> = { refIds: 'sources cited', referenceId: 'source', fromId: 'from', toId: 'to', url: 'URL', disputed: 'note', asOf: 'as-of date' };

/** `sections.0.points.2.text` reads "section 1, point 3, text". */
const fieldName = (path: string) =>
  path
    .split('.')
    .reduce<string[]>(
      (parts, part) =>
        /^\d+$/.test(part)
          ? [...parts.slice(0, -1), `${parts.at(-1)?.replace(/s$/, '')} ${Number(part) + 1}`]
          : [...parts, FIELD[part] ?? part.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)],
      [],
    )
    .join(', ');

/** Any value as text: ids as the names they stand for, a point or a section with its parts on their own lines. */
function plain(value: unknown, names: Map<string, string>): string {
  if (value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.map((v) => plain(v, names)).join(typeof value[0] === 'object' ? '\n' : ', ');
  if (typeof value === 'object' && value !== null) {
    const { id: _id, refIds, ...rest } = value as { id?: string; refIds?: string[] };
    return [...Object.values(rest).map((v) => plain(v, names)), refIds?.length ? `[${plain(refIds, names)}]` : '']
      .filter(Boolean)
      .join('\n');
  }
  return names.get(String(value)) ?? String(value);
}
