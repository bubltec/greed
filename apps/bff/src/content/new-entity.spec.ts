import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import {
  auditContent,
  changesSince,
  type Collection,
  CONTENT_TRAITS,
  type ContentTraits,
  ENTITY_DEFS,
  ENTITY_LIST,
  type EntityDef,
  type EntityName,
  InMemoryContentStore,
  InMemoryLinkCheckStore,
  searchText,
  STATUSES,
  type Status,
  type Topic,
} from '@greed/domain';
import { bespokeTools } from '../mcp/bespoke-tools.js';
import { crudTools } from '../mcp/crud-tools.js';
import { linkTools } from '../mcp/link-tools.js';
import { revisionTools } from '../mcp/revision-tools.js';
import { ContentService } from './content.service.js';
import { ENTITIES, ENTITY_SPECS } from './entities/index.js';
import { defineEntity } from './entity.js';

/**
 * Proves the claim in the architecture rule: a new content type is a def row, a traits row, a DTO
 * and a spec, and nothing else (service, store, cascades, MCP tools, search, audit, counts, drafts,
 * publishing) needs to change. The two types here exist only in this file; they are registered at
 * runtime and removed afterwards. If a change breaks this, a type has been named where a trait belongs.
 */

class NoteInputDto {
  @IsString()
  @Length(1, 100)
  text!: string;

  @IsOptional()
  @IsString()
  url?: string;

  @IsOptional()
  @IsIn(STATUSES)
  status?: Status;
}

interface Note {
  id: string;
  topicId: string;
  text: string;
  url?: string;
  /** References the note cites. */
  refIds?: string[];
  status?: Status;
  createdAt: string;
  updatedAt: string;
}

const noteDef: EntityDef = {
  name: 'note' as EntityName,
  collection: 'notes' as Collection,
  idPrefix: 'note',
  parent: 'topic',
  parentField: 'topicId',
  lifecycle: 'status',
  address: ({ id, parentId }) => ({ PK: `TOPIC#${parentId}`, SK: `NOTE#${id}` }),
  owns: (sk) => sk.startsWith('NOTE#'),
};

const memoDef: EntityDef = {
  name: 'memo' as EntityName,
  collection: 'memos' as Collection,
  idPrefix: 'memo',
  lifecycle: 'status',
  address: ({ id }) => ({ PK: `MEMO#${id}`, SK: 'MEMO' }),
  owns: (sk) => sk === 'MEMO',
};

const noteTraits: ContentTraits<Note> = {
  noun: 'note',
  topics: (n) => [n.topicId],
  label: (n) => n.text,
  mainField: 'text',
  texts: (n) => [{ field: 'text', value: n.text }],
  counted: { plural: 'notes' },
  logged: (n) => n.text,
  mapCitations: (n, fn) => ({ ...n, refIds: fn(n.refIds ?? []) }),
  mapUrls: (n, fn) => (n.url ? { ...n, url: fn(n.url) } : n),
};

// Only what every type must say: it stands alone, cites nothing and isn't counted or logged.
const memoTraits: ContentTraits<{ id: string; text: string }> = {
  noun: 'memo',
  topics: () => [],
  label: (m) => m.text,
  mainField: 'text',
  texts: (m) => [{ field: 'text', value: m.text }],
};

// A child of a topic that opts in to MCP.
const noteSpec = defineEntity<Note, NoteInputDto>({
  def: noteDef,
  dto: NoteInputDto,
  route: 'notes',
  fields: (input) => ({ text: input.text.trim(), url: input.url }),
  present: (note, { index }) => index.view(note.topicId),
  mcp: { create: true, update: true, deleteDraft: true, fields: { text: 'The note.' } },
});

// A top-level type with no `mcp` block: it must get no tools.
const memoSpec = defineEntity<{ id: string; text: string }, NoteInputDto>({
  def: memoDef,
  dto: NoteInputDto,
  route: 'memos',
  fields: (input) => ({ text: input.text.trim() }),
});

const registry = ENTITIES as Record<string, unknown>;
const defs = ENTITY_DEFS as Record<string, EntityDef>;
const traits = CONTENT_TRAITS as Record<string, ContentTraits<any>>;

beforeAll(() => {
  for (const [def, spec] of [[noteDef, noteSpec], [memoDef, memoSpec]] as const) {
    defs[def.name] = def;
    traits[def.name] = def === noteDef ? noteTraits : memoTraits;
    ENTITY_LIST.push(def);
    registry[def.name] = spec;
    ENTITY_SPECS.push(spec);
  }
});

afterAll(() => {
  for (const def of [noteDef, memoDef]) {
    delete defs[def.name];
    delete traits[def.name];
    delete registry[def.name];
    ENTITY_LIST.splice(ENTITY_LIST.indexOf(def), 1);
    ENTITY_SPECS.splice(ENTITY_SPECS.findIndex((s) => s.def === def), 1);
  }
});

const at = '2026-01-01T00:00:00.000Z';
const topic: Topic = {
  id: 't',
  kind: 'case',
  title: 'T',
  summary: '',
  sections: [],
  disputed: '',
  notes: '',
  tags: [],
  createdAt: at,
  updatedAt: at,
  status: 'draft',
};

const setup = () => {
  const content = new ContentService(new InMemoryContentStore({ topics: [topic] }));
  return { content, tools: new Map(crudTools(content).map((t) => [t.definition.name, t])) };
};
const notes = async (content: ContentService) =>
  ((await content.index(true)).snapshot as unknown as { notes: Note[] }).notes;

describe('a content type added from scratch', () => {
  it('gets create, update, status inheritance and delete from the generic service', async () => {
    const { content } = setup();
    const { item } = await content.create('note' as EntityName, { text: ' first ' }, 'ed', 't');
    expect(item).toMatchObject({ topicId: 't', text: 'first', status: 'draft', updatedBy: 'ed' }); // the topic is a draft
    const created = item as Note;

    const updated = await content.update('note' as EntityName, { id: created.id, parentId: 't' }, { text: 'second' }, 'ed');
    expect(updated.item).toMatchObject({ id: created.id, text: 'second', createdAt: created.createdAt });
    expect((updated.result as { topic: Topic }).topic.id).toBe('t'); // `present` returned the parent's view

    await expect(content.update('note' as EntityName, { id: created.id, parentId: 'other' }, { text: 'x' }, 'ed')).rejects.toThrow(/No topic/);
    await content.setStatus({ status: 'published', items: [{ type: 'note' as EntityName, id: created.id }] }, 'ed');
    expect((await notes(content))[0]!.status).toBe('published');
    await expect(content.removeDraft('note' as EntityName, created.id, 'ed')).rejects.toThrow(/published/);
  });

  it('is deleted along with its parent topic, with no cascade code of its own', async () => {
    const { content } = setup();
    await content.create('note' as EntityName, { text: 'a' }, 'ed', 't');
    await content.create('note' as EntityName, { text: 'b' }, 'ed', 't');
    expect(await notes(content)).toHaveLength(2);
    await content.remove('topic', { id: 't' }, 'ed');
    expect(await notes(content)).toEqual([]);
  });

  it('gets MCP tools only because it opted in, with schemas generated from its DTO', async () => {
    const { content, tools } = setup();
    expect([...tools.keys()].filter((n) => n.endsWith('_note')).sort()).toEqual(['create_note', 'update_note']);
    expect(tools.get('create_note')!.definition.inputSchema).toMatchObject({
      required: ['topicId', 'text'],
      properties: { text: { type: 'string', minLength: 1, maxLength: 100, description: 'The note.' } },
    });
    expect((tools.get('create_note')!.definition.inputSchema as { properties: object }).properties).not.toHaveProperty('status');
    expect(tools.get('update_note')!.definition.inputSchema).toMatchObject({ required: ['topicId', 'noteId'] });
    expect(tools.get('delete_draft')!.definition.inputSchema).toMatchObject({
      properties: { type: { enum: expect.arrayContaining(['note']) } },
    });

    // Tool calls go through the same validation and always create drafts.
    await tools.get('create_note')!.run({ topicId: 't', text: 'via mcp' }, 'me (mcp)');
    const [note] = await notes(content);
    expect(note).toMatchObject({ text: 'via mcp', status: 'draft' });
    await expect(tools.get('create_note')!.run({ topicId: 't', text: '' }, 'me')).rejects.toThrow(/text/);
    await tools.get('update_note')!.run({ topicId: 't', noteId: note!.id, text: 'edited' }, 'me');
    expect((await notes(content))[0]!.text).toBe('edited');
    await tools.get('delete_draft')!.run({ type: 'note', id: note!.id }, 'me');
    expect(await notes(content)).toEqual([]);
  });

  it('has no tools at all when it does not opt in, but still works through the service', async () => {
    const { content, tools } = setup();
    expect([...tools.keys()].filter((n) => n.includes('memo'))).toEqual([]);
    expect(tools.get('delete_draft')!.definition.inputSchema).toMatchObject({
      properties: { type: { enum: expect.not.arrayContaining(['memo']) } },
    });
    const { item } = await content.create('memo' as EntityName, { text: 'hi' }, 'ed');
    expect(item).toMatchObject({ text: 'hi', status: 'draft' });
    await content.remove('memo' as EntityName, { id: item.id }, 'ed');
    expect(((await content.index(true)).snapshot as unknown as { memos: unknown[] }).memos).toEqual([]);
  });

  describe('reaches every record-wide feature through its traits', () => {
    const stamp = { createdAt: at, updatedAt: at };
    const seed = {
      topics: [{ ...topic, status: 'published' as const }, { ...topic, id: 'u', title: 'U', status: 'published' as const }],
      references: [{ id: 'r1', topicId: 't', label: 'NPR', ...stamp }, { id: 'r2', topicId: 't', label: 'AP', status: 'draft' as const, ...stamp }],
      notes: [
        { id: 'n1', topicId: 't', text: 'harbor  log', refIds: ['r1', 'r2'], status: 'published', ...stamp },
        { id: 'n2', topicId: 't', text: 'unseen', status: 'draft', ...stamp },
      ],
      memos: [{ id: 'm1', text: 'harbor memo', status: 'published', ...stamp }],
    };
    const open = async () => {
      const content = new ContentService(new InMemoryContentStore(seed));
      return { content, index: await content.index(true) };
    };

    it('in search, the change list, the audit and the review queue', async () => {
      const { snapshot } = (await open()).index;
      expect(searchText(snapshot, { query: 'harbor' }).map((m) => `${m.topicId} ${m.type}:${m.id}`)).toEqual(['t note:n1', 'memo:m1 memo:m1']);
      expect(changesSince(snapshot, at).map((c) => c.type)).toEqual(expect.arrayContaining(['note', 'memo']));
      const report = auditContent(snapshot);
      expect(report.scanned).toMatchObject({ notes: 2, memos: 1 });
      expect(report.findings.find((f) => f.id === 'n1')).toMatchObject({ code: 'DOUBLE_SPACE', after: 'harbor log', topicTitle: 'T' });
      expect(report.findings.find((f) => f.id === 'n2')).toMatchObject({ code: 'PUBLISHED_WITH_DRAFT_CHILD', message: expect.stringContaining('draft note') });
      // r1 is cited only by a note, and that is enough.
      expect(report.findings.filter((f) => f.code === 'REF_ORPHAN')).toEqual([]);
    });

    it('on the topic, in its counts, in the log and in what the public sees', async () => {
      const { index } = await open();
      expect(index.view('t')).toMatchObject({ notes: [{ id: 'n1' }, { id: 'n2' }] });
      expect(index.summaries()[0]!.counts).toMatchObject({ notes: 2 });
      expect(index.summaries()[0]!.counts).not.toHaveProperty('memos');
      expect(index.drafts()).toContainEqual(expect.objectContaining({ type: 'note', id: 'n2', topicPublished: true }));
      const live = index.published();
      expect(live.view('t')).toMatchObject({ notes: [{ id: 'n1', refIds: ['r1'] }] });
      expect(live.allActivity().map((a) => a.type)).toContain('note');
      expect(live.allActivity().map((a) => a.type)).not.toContain('memo');
    });

    it('in search_topics, as its own min and max filter', async () => {
      const { content } = await open();
      const tool = bespokeTools(content).find((t) => t.definition.name === 'search_topics')!;
      expect(tool.definition.inputSchema).toMatchObject({ properties: { minNotes: { description: 'At least this many notes.' }, maxNotes: { type: 'integer' } } });
      expect(tool.definition.inputSchema).not.toHaveProperty('properties.minMemos');
      expect(await tool.run({ minNotes: 1 }, 'me')).toMatchObject({ topics: [{ id: 't' }] });
      expect(await tool.run({ maxNotes: 0 }, 'me')).toMatchObject({ topics: [{ id: 'u' }] });
      await expect(tool.run({ minNotes: -1 }, 'me')).rejects.toThrow(/minNotes/);
    });

    it('when an edit waits beside its live version, is compared, discarded or published', async () => {
      const { content } = await open();
      const note = 'note' as EntityName;
      const text = async () => ((await content.index(true)).published().snapshot as unknown as { notes: Note[] }).notes[0]!.text;
      const tools = new Map([...crudTools(content), ...revisionTools(content)].map((t) => [t.definition.name, t]));
      const edit = () => tools.get('update_note')!.run({ topicId: 't', noteId: 'n1', text: 'harbor diary' }, 'me');
      expect(await edit()).toMatchObject({ notes: [{ id: 'n1', text: 'harbor diary', pendingEdits: true }, { id: 'n2' }] });
      expect(await text()).toBe('harbor  log');
      expect(await tools.get('compare_to_live')!.run({ topicId: 't' }, 'me')).toMatchObject({
        total: 1,
        items: [{ type: 'note', id: 'n1', changes: [{ field: 'text', live: 'harbor  log', edited: 'harbor diary' }] }],
      });
      await content.discardEdits(note, { id: 'n1' }, 'me');
      expect((await notes(content))[0]).toMatchObject({ text: 'harbor  log' });
      await edit();
      await content.publish('topic', 't', 'me');
      expect(await text()).toBe('harbor diary');
    });

    it('when a link it points to is checked, or replaced everywhere', async () => {
      const { content } = await open();
      await content.create('note' as EntityName, { text: 'linked', url: 'https://old.gov/x' }, 'me', 't');
      const checks = new InMemoryLinkCheckStore();
      const tools = new Map(linkTools(content, async () => ({ status: 404 }), checks).map((t) => [t.definition.name, t]));
      expect(await tools.get('audit_links')!.run({}, 'me')).toMatchObject({ checked: 1, lines: [expect.stringMatching(/^t \| note:\S+ \| LINK_BROKEN high/)] });
      expect(await checks.loadAll()).toMatchObject([{ url: 'https://old.gov/x', code: 'LINK_BROKEN' }]);
      await tools.get('replace_urls')!.run({ replacements: [{ from: 'https://old.gov/x', to: 'https://new.gov/x' }], apply: true }, 'me');
      expect((await notes(content)).find((n) => n.text === 'linked')!.url).toBe('https://new.gov/x');
    });

    it('when its topic is published, or a source it cites is deleted', async () => {
      const { content } = await open();
      await content.publish('topic', 't', 'me');
      expect((await notes(content)).map((n) => n.status)).toEqual(['published', 'published']);
      await content.remove('reference', { id: 'r1', parentId: 't' }, 'me');
      expect((await notes(content))[0]!.refIds).toEqual(['r2']);
    });
  });
});
