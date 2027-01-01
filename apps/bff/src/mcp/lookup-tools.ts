import {
  changesSince,
  citedReferenceIds,
  CONTENT_TRAITS,
  ENTITY_NAMES,
  hostMatches,
  LINK_STATES,
  type LinkCheck,
  type LinkCheckStore,
  linkState,
  normalizeDomain,
  paywalledOutlet,
  type Reference,
  RELATION_KINDS,
  RELATION_PROVENANCES,
  searchText,
  STATUSES,
  statusOf,
} from '@greed/domain';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ContentService } from '../content/content.service.js';
import { stateOf } from '../content/entities/compact.js';
import { hostOf, normalizeText } from '../research/fetch.js';
import { type Args, optionalBoolean, optionalEnum, optionalEnums, optionalSince, optionalString, pageArgs, pageOf, requireString } from './args.js';
import type { Tool } from './tool.js';

const str = (description: string) => ({ type: 'string', description });
const status = { type: 'string', enum: STATUSES, description: 'Default both.' };
const paging = (limit: string) => ({
  limit: { type: 'number', description: limit },
  offset: { type: 'number', description: 'Entries to skip; use nextOffset from the previous call (null when done).' },
});
const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const MISSING = ['url', 'excerpt', 'publishedOn'] as const;
const TOP_DOMAINS = 15;

/** Read-only lookups across the whole record: sources, prose, links between topics, and what changed. */
export function lookupTools(content: ContentService, checks: LinkCheckStore): Tool[] {
  return [
    {
      definition: {
        name: 'search_references',
        title: 'Search references',
        description:
          'Find sources across every topic: all citations of one outlet (domain), every topic citing one page (url), or sources by words in the label, URL, excerpt, note or verdict. ' +
          'missing finds thin sources, e.g. ["excerpt"] for those with no supporting quote; excerptChars shows how long each quote is. ' +
          'linkState finds sources by how their link did when audit_links last checked it, without requesting anything; each source shows its linkState and lastChecked. ' +
          'Returns the sites most cited in the whole result (domains), then one page of sources with their topic.',
        inputSchema: {
          type: 'object',
          properties: {
            query: str('Words that must all appear in the label, URL, excerpt, note or verdict.'),
            domain: str('A site, subdomains included, e.g. "washingtonsun.com".'),
            url: str('One page’s address. Scheme, www, query string and trailing slash are ignored.'),
            topicId: str('Only this topic’s sources.'),
            status,
            paywalled: { type: 'boolean', description: 'True: only sources on an outlet marked paywalled in list_outlets. False: leave those out.' },
            missing: { type: 'array', items: { type: 'string', enum: MISSING }, description: 'Only sources lacking all of these.' },
            linkState: {
              type: 'array',
              items: { type: 'string', enum: LINK_STATES },
              description: 'Only sources whose link last came back as one of these, e.g. ["LINK_BROKEN", "LINK_MOVED"]. Sources without a URL never match.',
            },
            viralClaim: { type: 'boolean', description: 'Only sources that are (true) or are not (false) marked as a viral claim.' },
            cited: { type: 'boolean', description: 'Only sources that a point or perspective cites (true), or that nothing cites (false).' },
            ...paging('Default 50, max 200.'),
          },
        },
        annotations: { readOnlyHint: true },
      },
      run: (args) => searchReferences(content, checks, args),
    },
    {
      definition: {
        name: 'search_text',
        title: 'Search all text',
        description:
          'Search every piece of text on the record for a name or phrase: topic titles, summaries, section headings, points, closing notes, research notes and tags; sources; perspectives; link notes; ' +
          'attachment captions and extracted text; outlets; and the home and About pages, live and working copies. ' +
          'Ignores case, line breaks and curly or straight quotes; accents must match. Does not search who edited an item. ' +
          'One line per matching field: topic | type:id | field | status | text around the first match.',
        inputSchema: {
          type: 'object',
          properties: {
            query: str('The name or phrase.'),
            match: { type: 'string', enum: ['phrase', 'words'], description: 'phrase (default): the words together, in order. words: every word somewhere in the same field.' },
            types: { type: 'array', items: { type: 'string', enum: ENTITY_NAMES }, description: 'Default all.' },
            status,
            ...paging('Default 50, max 200.'),
          },
          required: ['query'],
        },
        annotations: { readOnlyHint: true },
      },
      run: async (args) => {
        const query = requireString(args, 'query');
        if (!query.trim()) throw new BadRequestException('query is required');
        const { snapshot } = await content.index(true);
        const found = searchText(snapshot, {
          query,
          match: optionalEnum(args, 'match', ['phrase', 'words']),
          types: optionalEnums(args, 'types', ENTITY_NAMES),
          status: optionalEnum(args, 'status', STATUSES),
        });
        const { items, ...page } = pageOf(found, pageArgs(args, 50, 200));
        return {
          ...page,
          lines: items.map((m) => `${m.topicId} | ${m.type}:${m.id} | ${m.field} | ${m.status} | ${m.snippet}${m.count > 1 ? ` (${m.count} matches)` : ''}`),
        };
      },
    },
    {
      definition: {
        name: 'list_relations',
        title: 'List links between topics',
        description:
          'Every link between topics, with both ends, the kind, the note, where it came from and its status. Pass topicId for one topic’s links (a hub). ' +
          'To find topics with few links, or topics not linked to a hub, use search_topics with maxRelations or notLinkedTo.',
        inputSchema: {
          type: 'object',
          properties: {
            topicId: str('Only links with this topic at either end.'),
            kind: { type: 'string', enum: RELATION_KINDS },
            provenance: { type: 'string', enum: RELATION_PROVENANCES },
            status,
            ...paging('Default 100, max 200.'),
          },
        },
        annotations: { readOnlyHint: true },
      },
      run: async (args) => {
        const topicId = optionalString(args, 'topicId');
        const kind = optionalEnum(args, 'kind', RELATION_KINDS);
        const provenance = optionalEnum(args, 'provenance', RELATION_PROVENANCES);
        const state = optionalEnum(args, 'status', STATUSES);
        const { snapshot, topicsById } = await content.index(true);
        if (topicId !== undefined && !topicsById.has(topicId)) throw new NotFoundException(`No topic "${topicId}"`);
        const end = (id: string) => ({ id, title: topicsById.get(id)!.title });
        const links = snapshot.relations
          // A link whose other end was deleted is invisible everywhere else too.
          .filter((r) => topicsById.has(r.fromId) && topicsById.has(r.toId))
          .filter((r) => topicId === undefined || r.fromId === topicId || r.toId === topicId)
          .filter((r) => (!kind || r.kind === kind) && (!provenance || r.provenance === provenance) && (!state || statusOf(r) === state))
          .map((r) => ({ relationId: r.id, from: end(r.fromId), to: end(r.toId), kind: r.kind, provenance: r.provenance, ...stateOf(r), note: r.note }))
          .sort((a, b) => a.from.title.localeCompare(b.from.title) || a.to.title.localeCompare(b.to.title) || a.relationId.localeCompare(b.relationId));
        const { items, ...page } = pageOf(links, pageArgs(args, 100, 200));
        return { ...page, relations: items };
      },
    },
    {
      definition: {
        name: 'list_changes',
        title: 'List changes since a date',
        description:
          'What was created, published or edited since a date, newest first, drafts included: for picking up where the last review stopped. ' +
          'Each item shows its latest edit only, and deleted items are not listed because no record of them is kept.',
        inputSchema: {
          type: 'object',
          properties: {
            since: str('YYYY-MM-DD (midnight UTC) or an ISO time.'),
            types: { type: 'array', items: { type: 'string', enum: ENTITY_NAMES }, description: 'Default all.' },
            status,
            ...paging('Default 100, max 200.'),
          },
          required: ['since'],
        },
        annotations: { readOnlyHint: true },
      },
      run: async (args) => {
        requireString(args, 'since');
        const since = optionalSince(args, 'since')!;
        const types = optionalEnums(args, 'types', ENTITY_NAMES);
        const state = optionalEnum(args, 'status', STATUSES);
        const all = changesSince((await content.index(true)).snapshot, since).filter((c) => (!types || types.includes(c.type)) && (!state || c.status === state));
        const counts = { created: 0, published: 0, updated: 0 };
        for (const c of all) for (const change of c.changes) counts[change]++;
        const { items, ...page } = pageOf(all, pageArgs(args, 100, 200));
        return { since, counts, ...page, changes: items };
      },
    },
  ];
}

/** How a source's link did, and where its page went if it moved. */
const linkOf = (check: LinkCheck | undefined) => ({ linkState: linkState(check), lastChecked: check?.checkedAt, movedTo: check?.finalUrl });

async function searchReferences(content: ContentService, checks: LinkCheckStore, args: Args) {
  const words = (optionalString(args, 'query') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const domainArg = optionalString(args, 'domain');
  const domain = domainArg === undefined ? undefined : normalizeDomain(domainArg);
  const urlArg = optionalString(args, 'url');
  const page = urlArg === undefined ? undefined : normalizeText(urlArg);
  if (urlArg !== undefined && !page) throw new BadRequestException('url must be an http(s) URL');
  const topicId = optionalString(args, 'topicId');
  const state = optionalEnum(args, 'status', STATUSES);
  const paywalled = optionalBoolean(args, 'paywalled');
  const missing = optionalEnums(args, 'missing', MISSING) ?? [];
  const viralClaim = optionalBoolean(args, 'viralClaim');
  const cited = optionalBoolean(args, 'cited');
  const states = optionalEnums(args, 'linkState', LINK_STATES);

  const [{ snapshot, topicsById }, saved] = await Promise.all([content.index(true), checks.loadAll()]);
  const checkOf = new Map(saved.map((c) => [c.url, c]));
  const citedIds = citedReferenceIds(snapshot);
  const onSite = (r: Reference, site: string) => hostMatches(hostOf(r.url) ?? '', site);
  const hits = snapshot.references.filter((r) => {
    if ((topicId && r.topicId !== topicId) || (state && statusOf(r) !== state)) return false;
    if (domain && !onSite(r, domain)) return false;
    if (page && (!r.url || normalizeText(r.url) !== page)) return false;
    if (paywalled !== undefined && !!paywalledOutlet(snapshot.outlets ?? [], hostOf(r.url) ?? '') !== paywalled) return false;
    if (missing.some((field) => r[field])) return false;
    if (viralClaim !== undefined && (r.viralClaim === true) !== viralClaim) return false;
    if (cited !== undefined && citedIds.has(r.id) !== cited) return false;
    if (states && (!r.url || !states.includes(linkState(checkOf.get(r.url))))) return false;
    const hay = CONTENT_TRAITS.reference.texts(r).map((t) => t.value).join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  hits.sort((a, b) => a.topicId.localeCompare(b.topicId) || a.id.localeCompare(b.id));

  const sites = new Map<string, number>();
  for (const r of hits) {
    const host = hostOf(r.url)?.replace(/^www\./, '');
    if (host) sites.set(host, (sites.get(host) ?? 0) + 1);
  }
  const { items, ...rest } = pageOf(hits, pageArgs(args, 50, 200));
  return {
    ...rest,
    topics: new Set(hits.map((r) => r.topicId)).size,
    domains: Object.fromEntries([...sites].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, TOP_DOMAINS)),
    references: items.map((r) => ({
      referenceId: r.id,
      topicId: r.topicId,
      topicTitle: topicsById.get(r.topicId)?.title ?? r.topicId,
      label: r.label,
      url: r.url,
      ...(r.url ? linkOf(checkOf.get(r.url)) : {}),
      publishedOn: r.publishedOn,
      ...stateOf(r),
      cited: citedIds.has(r.id),
      excerptChars: r.excerpt?.length ?? 0,
      excerpt: r.excerpt && short(r.excerpt, 160),
      note: r.note && short(r.note, 160),
      viralClaim: r.viralClaim,
    })),
  };
}
