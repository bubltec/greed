import {
  CONTENT_TRAITS,
  hostMatches,
  LINK_CODES,
  type LinkCheckStore,
  type LinkCode,
  normalizeDomain,
  replacementFor,
  STATUSES,
  URL_MATCHES,
  type UrlMatch,
  type UrlReplacement,
  type UrlUse,
  urlUses,
} from '@greed/domain';
import { BadRequestException } from '@nestjs/common';
import type { ContentService } from '../content/content.service.js';
import { ENTITIES } from '../content/entities/index.js';
import { checkLinks } from '../links/check.js';
import type { Probe } from '../links/probe.js';
import { hostOf } from '../research/fetch.js';
import { type Args, clamp, dto, optionalBoolean, optionalEnum, optionalEnums, optionalSince, optionalString, pageArgs, pageOf } from './args.js';
import { currentInput } from './crud-tools.js';
import type { Tool } from './tool.js';

const ALL_STATUSES = [...STATUSES, 'all'] as const;
const scopeSchema = {
  ids: { type: 'array', items: { type: 'string' }, description: 'Only on these topics; omit for the whole record.' },
  status: { type: 'string', enum: ALL_STATUSES, description: 'Status of the source. Default all.' },
};

/** The uses of an address that `ids` and `status` leave in. */
function scopeOf(args: Args): (use: UrlUse) => boolean {
  const { ids } = args;
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string' || !x))) throw new BadRequestException('ids must be an array of ids');
  const status = optionalEnum(args, 'status', ALL_STATUSES) ?? 'all';
  return (use) => (!ids || ids.includes(use.topicId)) && (status === 'all' || use.status === status);
}

/** Link upkeep: do the cited addresses still work, and replacing one everywhere it is cited. */
export function linkTools(content: ContentService, probe: Probe, checks: LinkCheckStore): Tool[] {
  return [
    {
      definition: {
        name: 'audit_links',
        title: 'Check that cited links still work',
        description:
          'Check the URLs on references: dead pages (404/410, domain gone), moved pages (with the new address), servers that block automated checks, ' +
          'server errors and cited paywalled outlets. One line per problem with the topic id and reference id; healthy links are only counted. ' +
          'Only URLs already cited are requested, never one you pass in, and no page body is read. Changes no content, but saves when each link was last checked and the result, ' +
          'which search_references shows and filters by: look there first for problems already found. ' +
          'For a regular recheck, pass notCheckedSince so only new, changed and overdue links are requested. Fix a dead or moved link everywhere with replace_urls. ' +
          'Checks about 25 links per call within a time budget; page with offset (nextOffset is null when done). A "blocked" link is not proof it is broken.',
        inputSchema: {
          type: 'object',
          properties: {
            ...scopeSchema,
            codes: { type: 'array', items: { type: 'string', enum: LINK_CODES }, description: 'Only report these codes.' },
            notCheckedSince: {
              type: 'string',
              description:
                'Only links whose last check is older than this date (YYYY-MM-DD) or ISO time, or that were never checked; a link whose URL changed counts as never checked. ' +
                'Keep it the same on every call until nextOffset is null.',
            },
            since: { type: 'string', description: 'Only references added or changed on or after this date (YYYY-MM-DD) or ISO time.' },
            domain: { type: 'string', description: 'Only links on this site or its subdomains, e.g. "epw.senate.gov".' },
            limit: { type: 'number', description: 'Distinct URLs per call. Default 25, max 40.' },
            offset: { type: 'number', description: 'Distinct URLs to skip; use nextOffset from the previous call.' },
          },
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      run: (args) => auditLinks(content, probe, checks, args),
    },
    {
      definition: {
        name: 'replace_urls',
        title: 'Replace URLs everywhere',
        description:
          'Replace an address on every reference that cites it, across all topics: a dead link with its new or archived address, or a whole site that moved (match "prefix"). ' +
          'Without apply it only lists what would change; show the user that list, then call again with apply: true. ' +
          'Drafts change at once; on a published reference the edit waits for review like any other. Only the address changes, so first open the new page and make sure it is the same source. ' +
          'unmatched lists addresses nothing cites. When remaining is not 0, repeat the same call to continue.',
        inputSchema: {
          type: 'object',
          properties: {
            replacements: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  from: { type: 'string', description: 'The address as stored, e.g. copied from an audit_links line.' },
                  to: { type: 'string', description: 'The http(s) address to use in its place.' },
                },
                required: ['from', 'to'],
              },
              minItems: 1,
              maxItems: MAX_REPLACEMENTS,
              description: 'When two apply to one address, the first wins.',
            },
            match: {
              type: 'string',
              enum: URL_MATCHES,
              description: 'exact (default): only that address. prefix: also every address under it, keeping the rest, so https://old.gov/news → https://new.gov/press also turns https://old.gov/news/1 into https://new.gov/press/1.',
            },
            apply: { type: 'boolean', description: 'True to save the changes. Default false: list them only.' },
            ...scopeSchema,
            limit: { type: 'number', description: 'Changes listed, or saved with apply, per call. Default 50, max 200.' },
            offset: { type: 'number', description: 'Changes to skip when listing; use nextOffset from the previous call. Ignored with apply.' },
          },
          required: ['replacements'],
        },
        annotations: { destructiveHint: false, idempotentHint: true },
      },
      run: (args, by) => replaceUrls(content, args, by),
    },
  ];
}

/**
 * The one place the server dials an address an editor typed, so it is bounded (see links/): only
 * URLs already on the record, http(s) on ports 80 and 443, public addresses only, headers read and
 * never a body, at most three redirects each vetted, a time budget per call. It never edits content.
 */
async function auditLinks(content: ContentService, probe: Probe, checks: LinkCheckStore, args: Args) {
  const inScope = scopeOf(args);
  const wanted = optionalEnums<LinkCode>(args, 'codes', LINK_CODES);
  const since = optionalSince(args, 'since');
  const overdue = optionalSince(args, 'notCheckedSince');
  // A check made now would still count as too old, so the same links would come back on every call.
  if (overdue && overdue > new Date().toISOString()) throw new BadRequestException('notCheckedSince must not be in the future');
  const domainArg = optionalString(args, 'domain');
  const domain = domainArg === undefined ? undefined : normalizeDomain(domainArg);
  const limit = clamp(args.limit, 25, 1, 40);
  const offset = clamp(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);

  const [{ snapshot }, saved] = await Promise.all([content.index(true), overdue ? checks.loadAll() : []]);
  const recent = new Set(saved.filter((c) => c.checkedAt >= overdue!).map((c) => c.url));
  const uses = urlUses(snapshot).filter(
    (u) => inScope(u) && (!since || u.updatedAt >= since) && (!domain || hostMatches(hostOf(u.url) ?? '', domain)) && !recent.has(u.url),
  );
  // One request per distinct URL, however many references cite it.
  const byUrl = groupBy(uses, (u) => u.url);
  const urls = [...byUrl.keys()];

  const results = await checkLinks(urls.slice(offset, offset + limit), probe, { outlets: snapshot.outlets ?? [] });
  const checkedAt = new Date().toISOString();
  await checks.save(results.map((r) => ({ ...r, checkedAt })));

  const counts: Partial<Record<LinkCode, number>> = {};
  const lines: string[] = [];
  let healthy = 0;
  for (const { url, code, confidence, detail, finalUrl } of results) {
    const cites = byUrl.get(url)!;
    if (!code) {
      healthy += cites.length;
      continue;
    }
    counts[code] = (counts[code] ?? 0) + cites.length;
    if (wanted && !wanted.includes(code)) continue;
    for (const u of cites) lines.push(`${u.topicId} | ${u.type}:${u.id} | ${code} ${confidence} | ${detail} | ${url}${finalUrl ? ` → ${finalUrl}` : ''}`);
  }
  const reached = offset + results.length;
  // With notCheckedSince, the links just checked drop out of the next call's list, so it starts at the same place.
  const next = overdue ? offset : reached;
  return { checked: results.length, totalUrls: urls.length, healthy, counts, offset, nextOffset: reached < urls.length ? next : null, lines };
}

const MAX_REPLACEMENTS = 50;
/** Each save rereads the record, so a long list stops here and continues on the next call, inside the API's 29 s limit. */
const REPLACE_BUDGET_MS = 18_000;

export async function replaceUrls(content: ContentService, args: Args, by: string, now: () => number = Date.now) {
  const match = optionalEnum(args, 'match', URL_MATCHES) ?? 'exact';
  const replacements = replacementsOf(args.replacements, match);
  const inScope = scopeOf(args);
  const swap = (url: string) => replacementFor(url, replacements, match);

  const changes = urlUses((await content.index(true)).snapshot).flatMap((use) => {
    const change = inScope(use) ? swap(use.url) : undefined;
    return change ? [{ ...use, ...change, line: `${use.topicId} | ${use.type}:${use.id} | ${use.status} | ${use.url} → ${change.to}` }] : [];
  });
  const used = new Set(changes.map((c) => c.by));
  const unmatched = replacements.filter((r) => !used.has(r)).map((r) => r.from);
  const window = pageArgs(args, 50, 200);
  if (!optionalBoolean(args, 'apply')) {
    const { items, ...page } = pageOf(changes, window);
    return { applied: false, ...page, lines: items.map((c) => c.line), unmatched };
  }

  // Each item is saved once, however many of its addresses change.
  const items = [...groupBy(changes, (c) => `${c.type}:${c.id}`).values()];
  const deadline = now() + REPLACE_BUDGET_MS;
  const replaced: string[] = [];
  const skipped: string[] = [];
  let waiting = 0;
  let done = 0;
  for (const group of items) {
    if (replaced.length >= window.limit || now() >= deadline) break;
    done++;
    const { type, id, status } = group[0]!;
    try {
      const spec = ENTITIES[type];
      const edited = CONTENT_TRAITS[type].mapUrls!(await content.find(type, id), (url) => swap(url)?.to ?? url);
      await content.update(type, { id }, await dto(spec.dto, currentInput(spec, edited)), by);
      replaced.push(...group.map((c) => c.line));
      if (status === 'published') waiting++;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      skipped.push(...group.map((c) => `${c.line} (${reason})`));
    }
  }
  return { applied: true, total: changes.length, replaced, waitingForReview: waiting, skipped, remaining: items.slice(done).flat().length, unmatched };
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

function replacementsOf(value: unknown, match: UrlMatch): UrlReplacement[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_REPLACEMENTS) {
    throw new BadRequestException(`replacements must be a list of 1 to ${MAX_REPLACEMENTS} { from, to } pairs`);
  }
  const seen = new Set<string>();
  const list = value.map((pair: unknown) => {
    const { from, to } = (pair ?? {}) as Partial<Record<keyof UrlReplacement, unknown>>;
    if (typeof from !== 'string' || !from.trim() || typeof to !== 'string') throw new BadRequestException('Each replacement needs a from and a to address');
    const clean = { from: from.trim(), to: to.trim() };
    if (!hostOf(clean.to)) throw new BadRequestException(`"${clean.to}" is not an http(s) address`);
    if (seen.has(clean.from)) throw new BadRequestException(`"${clean.from}" is listed twice`);
    seen.add(clean.from);
    return clean;
  });
  // Repeating the call continues it, so what it already changed must not match again.
  const again = list.find(({ to }) => replacementFor(to, list, match));
  if (again) throw new BadRequestException(`"${again.to}" would itself be replaced; give each address its final form`);
  return list;
}
