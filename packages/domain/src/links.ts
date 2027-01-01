import { CONTENT_TRAITS, contentTypes, historyOf, homeOf } from './content-traits.js';
import type { ContentSnapshot, Status } from './entities.js';
import { type EntityName, itemsOf } from './entity-defs.js';

/**
 * The web addresses on the record: where they are, how the last check of each went, and
 * replacing one wherever it is used.
 *
 * A check belongs to the address, not to the source that cites it. Saving one never touches
 * an editor's row (so it can't overwrite an edit or look like one), sources that share a page
 * share its check, and a source given a new address counts as never checked.
 */
export const LINK_CODES = ['LINK_BROKEN', 'LINK_MOVED', 'LINK_BLOCKED', 'LINK_ERROR', 'LINK_UNCHECKED', 'LINK_PAYWALLED'] as const;
export type LinkCode = (typeof LINK_CODES)[number];

export interface LinkResult {
  url: string;
  /** Absent when the link is fine. */
  code?: LinkCode;
  confidence?: 'high' | 'medium' | 'low';
  detail: string;
  /** Where a moved link now lives. */
  finalUrl?: string;
}

/** The latest result for one address. */
export interface LinkCheck extends LinkResult {
  /** ISO time. */
  checkedAt: string;
}

export const LINK_STATES = ['LINK_OK', ...LINK_CODES, 'LINK_NEVER_CHECKED'] as const;
export type LinkState = (typeof LINK_STATES)[number];
export const linkState = (check: LinkCheck | undefined): LinkState => (check ? (check.code ?? 'LINK_OK') : 'LINK_NEVER_CHECKED');

/** Whether an editor has an address to correct. A site that refuses robots, or http becoming https, is not worth their time. */
export const needsNewUrl = ({ code, confidence }: LinkResult): boolean => code === 'LINK_BROKEN' || (code === 'LINK_MOVED' && confidence !== 'low');

/** Persistence port for link checks. Kept apart from ContentStore: a check is a fact about the web, not content. */
export interface LinkCheckStore {
  loadAll(): Promise<LinkCheck[]>;
  /** Replaces whatever was saved for each address. */
  save(checks: readonly LinkCheck[]): Promise<void>;
}

export class InMemoryLinkCheckStore implements LinkCheckStore {
  private readonly checks = new Map<string, LinkCheck>();

  async loadAll() {
    return structuredClone([...this.checks.values()]);
  }

  async save(checks: readonly LinkCheck[]) {
    for (const check of checks) this.checks.set(check.url, structuredClone(check));
  }
}

export function urlsOf(type: EntityName, item: { id: string }): string[] {
  const urls: string[] = [];
  CONTENT_TRAITS[type].mapUrls?.(item, (url) => (urls.push(url), url));
  return urls;
}

/** One place an address is used. An item with an edit waiting is read as edited. */
export interface UrlUse {
  url: string;
  type: EntityName;
  id: string;
  /** The topic it is listed under, or the item itself when it has none. */
  topicId: string;
  status: Status;
  updatedAt: string;
}

/** Every use of an address, by topic, then item. */
export function urlUses(snapshot: ContentSnapshot): UrlUse[] {
  return contentTypes()
    .flatMap(({ def }) =>
      itemsOf(snapshot, def).flatMap((item) => {
        const { status, updatedAt } = historyOf(def.name, item);
        return urlsOf(def.name, item).map((url) => ({ url, type: def.name, id: item.id, topicId: homeOf(def.name, item), status, updatedAt }));
      }),
    )
    .sort((a, b) => a.topicId.localeCompare(b.topicId) || a.id.localeCompare(b.id));
}

export interface UrlReplacement {
  from: string;
  to: string;
}

/** `exact`: that address only. `prefix`: also everything under it, with the rest of the address kept. */
export const URL_MATCHES = ['exact', 'prefix'] as const;
export type UrlMatch = (typeof URL_MATCHES)[number];

/** The first replacement that applies to an address, and what the address becomes. */
export function replacementFor(url: string, replacements: readonly UrlReplacement[], match: UrlMatch = 'exact'): { by: UrlReplacement; to: string } | undefined {
  for (const by of replacements) {
    if (url === by.from) return { by, to: by.to };
    if (match === 'exact') continue;
    const from = by.from.replace(/\/+$/, '');
    const rest = url.slice(from.length);
    // Only at a boundary: https://a.gov is not a prefix of https://a.gov.example.com, nor /news of /newsroom.
    if (url.startsWith(from) && /^([/?#]|$)/.test(rest)) return { by, to: by.to.replace(/\/+$/, '') + rest };
  }
  return undefined;
}
