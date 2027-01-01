import { compareToLive, drafts, type EditChange, ENTITY_DEFS, type EntityName, itemsOf, splitChange } from '@greed/domain';
import { NotFoundException } from '@nestjs/common';
import type { ContentService } from '../content/content.service.js';
import { ITEM_TYPES } from '../content/content.dto.js';
import { type Args, optionalEnum, optionalString, pageArgs, pageOf, requireString } from './args.js';
import type { Tool } from './tool.js';

const str = (description: string) => ({ type: 'string', description });

/** Longer texts are cut to what differs, with this much shared text on each side. */
const WHOLE = 600;
const CONTEXT = 120;
/** And no more than this of the part that differs (an attachment's text can be very long). */
const MOST = 4000;

/** Edits waiting on published items: what they would change, and dropping one. */
export function revisionTools(content: ContentService): Tool[] {
  return [
    {
      definition: {
        name: 'compare_to_live',
        title: 'Compare edits to the live version',
        description:
          'What the edits waiting on published items would change: for each item, every changed field with its `live` value (what readers see now) beside its `edited` value (what they will see once it is published). ' +
          'A change with only `edited` was added; one with only `live` was removed. Long text is cut to the part that differs, marked with …. ' +
          'Pass topicId for one topic and everything on it, or omit it for every waiting edit, newest first. New drafts have no live version; list_drafts shows those.',
        inputSchema: {
          type: 'object',
          properties: {
            topicId: str('Only edits to this topic and what is listed under it.'),
            limit: { type: 'number', description: 'Items per call. Default 20, max 50.' },
            offset: { type: 'number', description: 'Entries to skip; use nextOffset from the previous call (null when done).' },
          },
        },
        annotations: { readOnlyHint: true },
      },
      run: (args) => compare(content, args),
    },
    {
      definition: {
        name: 'discard_edits',
        title: 'Discard edits',
        description:
          'Drop the edit waiting on one published item, so it goes back to the live version readers see. The edit cannot be recovered. ' +
          'Nothing public changes. Only call this when the user asks to discard it.',
        inputSchema: {
          type: 'object',
          properties: { type: { type: 'string', enum: ITEM_TYPES }, id: str('Item id, from list_drafts or compare_to_live.') },
          required: ['type', 'id'],
        },
        annotations: { destructiveHint: true },
      },
      run: async (args, by) => {
        requireString(args, 'type');
        const type = optionalEnum(args, 'type', ITEM_TYPES)!;
        const id = requireString(args, 'id');
        await content.discardEdits(type, { id }, by);
        return { discarded: id, type };
      },
    },
  ];
}

async function compare(content: ContentService, args: Args) {
  const topicId = optionalString(args, 'topicId');
  const { snapshot, topicsById } = await content.index(true);
  if (topicId !== undefined && !topicsById.has(topicId)) throw new NotFoundException(`No topic "${topicId}"`);
  const waiting = drafts(snapshot).filter((d) => d.change === 'edit' && (topicId === undefined || d.topicId === topicId));
  const { items, ...page } = pageOf(waiting, pageArgs(args, 20, 50));
  const stored = (type: EntityName, id: string) => itemsOf(snapshot, ENTITY_DEFS[type]).find((i) => i.id === id)!;
  return { ...page, items: items.map((entry) => ({ ...entry, changes: compareToLive(stored(entry.type, entry.id)).map(trim) })) };
}

function trim(change: EditChange): EditChange {
  const { field, live, edited } = change;
  if (typeof live !== 'string' || typeof edited !== 'string' || Math.max(live.length, edited.length) <= WHOLE) {
    return { field, ...(live === undefined ? {} : { live: cut(live) }), ...(edited === undefined ? {} : { edited: cut(edited) }) };
  }
  const { before, after, ...middle } = splitChange(live, edited);
  const start = before.length > CONTEXT ? `…${before.slice(-CONTEXT)}` : before;
  const end = after.length > CONTEXT ? `${after.slice(0, CONTEXT)}…` : after;
  return { field, live: start + cut(middle.live) + end, edited: start + cut(middle.edited) + end };
}

const cut = <T>(value: T): T => (typeof value === 'string' && value.length > MOST ? (`${value.slice(0, MOST)}… (${value.length - MOST} more characters)` as T) : value);
