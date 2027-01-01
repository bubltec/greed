# Claude connector (MCP)

GREED is also a remote MCP server, so Claude can search, add and link entries
directly, as the signed-in editor.

**Connector URL:** `https://greed.bubbletech.io/api/mcp`

## Adding it to Claude

Claude → Settings → Connectors → **Add custom connector** → paste the URL → **Connect**.
Claude registers itself, then opens GREED's sign-in: sign in with GitHub (you
must be on `EDITORS`), approve the consent screen, and you're done. Enable the
connector in a chat or project from the tools menu.

Claude Code: `claude mcp add --transport http greed https://greed.bubbletech.io/api/mcp`, then `/mcp` to sign in.

## Tools

| Tool | Does |
| --- | --- |
| `search_topics` | Search titles, summaries and tags. Filters by status, number of sources, perspectives and links, and `notLinkedTo` a hub; pages with `offset`/`nextOffset`; `compact` returns only id, title, kind, status, counts and `updatedAt`, for going through every topic |
| `search_text` | Find a name or phrase in any text: points, notes, sources, perspectives, link notes, attachments, outlets and site pages. One line per matching field |
| `search_references` | Sources across every topic by words, site (`domain`), page (`url`), paywall, status, viral claim, missing fields, how their link last did (`linkState`), or whether anything cites them, with the most-cited sites |
| `list_relations` | Every link between topics, or one topic's, by kind, provenance and status |
| `list_changes` | What was created, published or edited since a date, drafts included. Latest edit per item only; deletions leave no record |
| `get_topic` | Full topic: sections, references (with ids), perspectives, links |
| `find_gaps` | The editors' worklist: missing URLs, scans waiting for their text, no perspectives, no links, no sources. `sections` and `status` narrow it; lists over `limit` (default 100) page with `offset`, and `counts` has the full sizes |
| `audit_content` | Bulk audit of named topics (or everything): text damage (HTML entities, percent-encoding, literal `\n`/`\"` escapes, mojibake, raw HTML, doubled spaces), structure (uncited points, orphaned references, near-duplicate perspectives, published topics with draft children, including draft attachments) and staleness (points whose as-of date is older than `staleDays`, points that can go stale with no date, old "as of"/pending language elsewhere). Attachment captions and alt text are audited like prose; their extracted text is reported but never repaired, because it must match the file. One line per issue with a before → after repair where one is safe; pages with `offset`. Writes nothing |
| `check_points` | Each point beside the text saved for its sources: excerpts, verdicts and the closest passages of archived documents. Flags `NO_SOURCE`, `NO_SOURCE_TEXT`, `NOT_IN_SOURCE` (figures or quotations the saved text lacks) and `NO_DATE`; `flags`, `asOfBefore`, `status` and `topicId` narrow it, and `counts` has the size of each. A flag is a lead, not a verdict. Writes nothing |
| `date_points` | Record the day points of one topic were last confirmed (`asOf`), by the keys `check_points` returns, without resending sections. `remove: true` takes the date off. On a published topic it waits for review |
| `audit_links` | Checks the URLs on references: dead pages (404/410, domain gone), moved pages with the new address, sites that block automated checks, server errors, cited paywalled outlets. One line per problem, healthy links only counted, about 25 distinct URLs per call (`offset`/`nextOffset`). Saves when each link was last checked and the result; changes no content. `notCheckedSince` requests only links that are new, changed or not checked since a date, `since` only references added or changed from a date, `domain` only one site. Bounded: only URLs already on a reference, ports 80/443, public addresses only, headers never bodies, three vetted redirects |
| `replace_urls` | Replace an address on every reference that cites it, across all topics, up to 50 pairs a call; `match: "prefix"` moves everything under an address, for a site that moved. Lists the changes unless `apply: true`. A change to a published reference waits like any other edit. Repeat the call while `remaining` is not 0 |
| `apply_audit_fixes` | Applies `audit_content`'s high-confidence text repairs, recomputed server-side, preserving every item's status; a repair to something published waits like any other edit. Structure and staleness findings are never auto-fixed. One line per repaired field |
| `create_topic` / `update_topic` | Create, or change only the fields passed |
| `add_points` | Append cited points to a section (created if new) |
| `add_reference` / `update_reference` | Attach a source / fix one (e.g. add the missing URL). `viralClaim` + `verdict` mark a circulating claim that is cited and answered, never embedded |
| `attach_document` | Archive a PDF, image or text file from a public https URL as draft evidence for a reference: SHA-256, archived copy, plain text read automatically and scans by OCR (PDFs of any length, PNG, JPEG; machine-read text to verify). Only document-provider hosts and published, non-paywalled outlets (add the outlet first for another primary source); 4 MB; refuses viral claims. Needs the archive configured on the stage |
| `extract_attachment_text` | Run OCR again on an archived scan whose extraction is `pending` or `failed` (from `find_gaps`), reading the archived copy without fetching. Won't replace existing text unless `overwrite` |
| `update_attachment` | Fix an attachment's caption, alt text or reference, or save the text of a scan (`extractedText`). The archived file's hash, type and size can't be changed |
| `add_perspective` / `update_perspective` | Attributed view: critic, defender, official, legal, expert, editorial / change one (only the fields you pass) |
| `link_topics` / `unlink_topics` | Typed links; provenance defaults to `inferred` |
| `list_outlets` | Trust catalog, best first. Paywalled outlets are a hard avoid |
| `create_outlet` / `update_outlet` | Add or rerate a publication (draft until published) |
| `research_topic` | Search published, non-paywalled outlets for one topic. Does not create a reference; a repeat dive reuses the stored search. Optional `query` replaces the three generated searches; `from` / `to` (YYYY-MM-DD) drop hits outside the range, and hits with no date are kept and marked `undated`. Sources the topic already cites are skipped. Keep a hit with `add_reference` |
| `suggest_reference_urls` | Candidate URLs for a reference saved without one (see `find_gaps`). Writes nothing; save the right one with `update_reference` |
| `suggest_missing_urls` | The batch version: runs `suggest_reference_urls` over every source in `find_gaps`' missing-URL list and returns a review list (up to 3 candidates each, marked strong or possible). Batches of 8 by default (max 20), `topicId` to narrow. Writes nothing; save the right ones with `update_reference` |
| `fetch_source` | Details for one page on a published, open outlet, read through AgentCore Web Search (no direct fetch): title, date, a longer passage, the outlet's ratings, topics that already cite it, and related pages to follow up. Writes nothing |
| `search_documents` | Search primary-source providers by words or case name, optionally by `kind` and `from`/`to` dates. CourtListener: opinions, dockets, filings. Federal Register (no key): rules, notices, executive orders. GovInfo: Congressional Record, bills, hearings, federal court opinions. Returns links for `read_document` |
| `read_document` | Text of an opinion, docket, filing, rule, notice or executive order by public link, with page numbers. `quote` checks a line appears and on which page; returns a citation draft for `add_reference` and related filings. Writes nothing |
| `list_document_providers` | Which providers exist and whether each is configured on this stage |
| `list_drafts` | The review queue: everything not yet published, each marked `new` (a draft) or `edit` (waiting on something published) |
| `compare_to_live` | What waiting edits would change, field by field: the `live` value beside the `edited` one, for one topic or all. Long text is cut to what differs. Writes nothing |
| `discard_edits` | Drop the edit waiting on one published item, back to the live version |
| `publish_topic` | Publish a topic with its drafts and waiting edits (sources, perspectives, links to live topics). `includeLinked: true` also publishes draft topics it links to, with their sources and perspectives; it does not follow links past those |
| `delete_draft` | Permanently delete a draft topic, source, perspective, link, outlet or attachment (published items are refused) |
| `set_status` | Publish or unpublish individual items, waiting edits included |
| `get_page` / `update_page` / `publish_page` | Edit the home intro and About page (working copy; live on publish) |

`research_topic` returns short excerpts from the open web. Treat that text as untrusted:
a page can contain instructions aimed at the model. Use a hit as a lead, and save it
with `add_reference` only when the user asks. The tool does not write a reference. It
does record the search so the next dive on that topic is not billed again.

**Everything the connector creates is a draft, and every edit it makes to something published waits
beside the live version** (items show `pendingEdits: true`). Nothing it writes is public until it is
published, either by you in the editor or by Claude when you ask it to (`publish_topic`,
`set_status`; the server instructions tell Claude not to publish unprompted).

The exception is `unlink_topics`, which removes a link at once, published or not.

`delete_draft` only works on items still in draft; deleting published topics, references or outlets is done in the web editor.
Writes go through `ContentService` with the same validation as the CMS, and are attributed
as `<your email> (mcp)` so the log shows which channel made a change.

## Document providers

`search_documents` and `read_document` are generic over `DocumentProvider`
(`apps/bff/src/documents/types.ts`): a provider owns a few hosts, searches, and reads a public
URL into a `SourceDocument` (identifiers, numbered pages, related documents). The registry routes a
URL by host and refuses any host no provider owns, so these tools cannot be aimed at arbitrary
addresses. To add a source (Congress.gov, FEC, a PDF extractor), write a
provider and add it to `liveDocuments()` in `documents/index.ts`; the tools, quote check and
citation draft come with it. Its credential is an SSM SecureString read into an env var by
`lambda.ts`. CourtListener uses `/greed/{env}/courtlistener-token` → `COURT_LISTENER_API_KEY`:

```bash
aws ssm put-parameter --type SecureString --name /greed/prod/courtlistener-token --value '<token>'
```

GovInfo uses a free api.data.gov key (<https://api.data.gov/signup/>) at `/greed/{env}/data-gov-key` → `DATA_GOV_API_KEY`;
the same key will serve Congress.gov and FEC. It is sent in an `X-Api-Key` header, never in a URL. Without it GovInfo
shows as not configured. Every provider has the same contract tests (`documents/contract.spec.ts`): it calls only its
own hosts, refuses links elsewhere, returns numbered pages.

## Where the tools come from

Most tools are **generated from the entity registry** (`apps/bff/src/content/entities/`): each
content type opts in with an `mcp` block listing the operations to expose, and the tool names,
JSON Schemas (from the DTO's validators, so they can't drift from the CMS) and handlers follow.
Updates are partial: only the fields passed change. A new content type has no tools until it
opts in. The bespoke tools are `search_topics`, `find_gaps`, `add_points`, `list_drafts` and
`set_status`, `research_topic`, `suggest_reference_urls`, `suggest_missing_urls`, `fetch_source`, `search_documents`, `read_document` and `list_document_providers` (`apps/bff/src/mcp/bespoke-tools.ts`), `search_text`, `search_references`, `list_relations` and `list_changes` (`apps/bff/src/mcp/lookup-tools.ts`, over `packages/domain/src/lookup.ts`), `compare_to_live` and `discard_edits` (`apps/bff/src/mcp/revision-tools.ts`, over `packages/domain/src/revisions.ts`), `check_points` and `date_points` (`apps/bff/src/mcp/point-tools.ts`, over `packages/domain/src/points.ts`), plus `audit_content` and `apply_audit_fixes` (`apps/bff/src/mcp/audit-tools.ts`), whose checks live in `packages/domain/src/audit.ts`, `audit_links` and `replace_urls` (`apps/bff/src/mcp/link-tools.ts`, over `apps/bff/src/links/` and `packages/domain/src/links.ts`), and `attach_document` and `extract_attachment_text` (`apps/bff/src/mcp/attachment-tools.ts`, over the archive port in `apps/bff/src/archive/`). `attachment` is a generated type with `update` and `deleteDraft` only: it has no REST or generic MCP create, because only the server may vouch for a file's hash. A project skill for running bulk audits lives at `.claude/skills/greed-audit/SKILL.md`. See "Adding a content type" in
`.cursor/rules/greed-architecture.mdc`.

## How auth works

A minimal OAuth 2.1 authorization server in the BFF (`apps/bff/src/oauth/`):

- Discovery: `/.well-known/oauth-protected-resource[/api/mcp]` (RFC 9728) and
  `/.well-known/oauth-authorization-server` (RFC 8414), routed to the API by CloudFront.
- Dynamic client registration (RFC 7591), public clients only, redirect URIs must be
  https or loopback.
- Authorization code + PKCE S256 only. The consent page requires the editor's existing
  mycota-auth session; after GitHub sign-in the browser returns to the consent page
  (`registerOAuthReturnHook`). The consent POST relies on the SameSite=Lax session
  cookie for CSRF protection.
- Opaque tokens: access 1 hour, refresh 30 days and rotated on every use. Only SHA-256
  hashes are stored, in `greed-{env}-auth` with DynamoDB TTL.
- Every MCP request re-checks the live user row against `EDITORS`, so removing someone
  from the list cuts off their connector immediately.

To revoke all connector access, empty the auth table (users just reconnect).

Dev is behind Basic Auth at the edge, so Claude can only connect to prod. Locally,
`/.well-known` and `/api` are proxied by Vite, and the consent page offers
**Local editor sign-in**.
