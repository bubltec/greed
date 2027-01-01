---
name: greed-audit
description: Audit GREED entries in bulk for encoding/escaping damage, structural problems and stale claims, and apply safe repairs. Use when asked to audit, clean up, or check many entries (or all entries) — never audit entry-by-entry with get_topic.
---

# Auditing GREED content

The server does the scanning; you do the judging. `audit_content` reads the
whole record in one call and returns one compact line per issue. Reading
entries one at a time with `get_topic` to look for problems wastes the
context window and will not finish — do not do it.

## Workflow

1. **Scope.** If the user named entries, pass their ids as `ids`. If they
   said "all", omit `ids`. Narrow with `categories` (`text`, `structure`,
   `staleness`) or `codes` when they asked for one kind of problem.
2. **Dry run.** Call `audit_content` and page with `offset`/`nextOffset`
   (default 50 lines per call) until `nextOffset` is null. Report the
   headline first: how many entries were scanned, the total, and the
   per-code counts — then the lines, grouped by code. Each line is
   `topic | type:id | field | CODE confidence | before → after`.
3. **Fast fix.** Lines whose code has a `→ after` repair and `high`
   confidence are safe to apply in bulk. When the user asked for cleanup
   (not just a report), call `apply_audit_fixes` with the same scope —
   it recomputes repairs server-side, never publishes or unpublishes
   anything, and returns one line per repaired field. A repair to something
   published waits as an edit: tell the user it needs publishing. Batch with `limit`
   (default 50) and repeat until `remainingFixable` is 0.
4. **Re-audit.** Run `audit_content` once more on the same scope and show
   what remains. What remains needs a human or a targeted fix, below.
5. **Never invent repairs.** Do not hand-write replacement text for a
   finding and push it through `update_*` unless the user approved that
   exact wording. `apply_audit_fixes` exists so repairs are deterministic.

## Attachments and links

- `audit_content` also covers attachments: caption and alt text are repaired like
  prose; **extracted text is never auto-fixed** (it must match the file), so a
  finding there means compare it with the archived file and fix it with
  `update_attachment` only with wording the user approved. A draft attachment
  on a published topic shows up as `PUBLISHED_WITH_DRAFT_CHILD`.
- `find_gaps` lists scans still needing text (`pending` or `failed`); run
  `extract_attachment_text` on them. A multi-page PDF may answer "still
  reading": call again after a minute. OCR text is a machine reading, so say so
  when you quote it.
- For a regular review, start with `list_changes` (`since` the last one). For links, call
  `audit_links` with `notCheckedSince` (a month ago is a good default): it requests only links
  that are new, changed or overdue. Keep the date the same and page until `nextOffset` is null.
- Problems already found are saved: list them with `search_references` and
  `linkState: ["LINK_BROKEN", "LINK_MOVED"]` instead of checking again.
- `audit_links` checks whether cited URLs still work. It requests only URLs
  already on references, pages ~25 URLs per call (`offset`/`nextOffset`), and
  reports lines like `topic | reference:id | CODE confidence | detail | url`.
  `LINK_BROKEN` (404/410 or the domain is gone) and `LINK_MOVED … → new` are
  worth acting on: open the new address to confirm it is the same page, then fix it on
  every topic at once with `replace_urls` (show the user its list before `apply: true`). `LINK_BLOCKED` means the site
  refuses automated checks, not that the link is dead: leave it or ask the user.
  `LINK_PAYWALLED` flags a cited paywalled outlet; `LINK_UNCHECKED` is a URL it
  will not request (private address, odd port). It never edits content.

## Checking points against their sources

- `check_points` puts each point beside the saved text of its sources. Start with
  `flags: ["NOT_IN_SOURCE"]`, then `["NO_SOURCE_TEXT"]`; for a regular check, pass
  `asOfBefore` to get the dated points that are due.
- Read both sides yourself. A flag is a lead: the saved excerpt may just be short, so open
  the page with `fetch_source` or `read_document` before calling a point wrong. A point
  with no flag can still overstate its source.
- When a point is confirmed and it is one that can change, record it with `date_points`.
  Never date a point you did not check. Propose any rewording to the user first.

## Looking things up across the record

- `search_text` finds a name or phrase anywhere, `search_references` lists sources by
  site, page or missing excerpt, `list_relations` lists links, and `search_topics` with
  `compact` and `offset` goes through every topic. Use these before `get_topic`.

## What the codes mean

- **Text, auto-fixable (`high`):** `ENC_HTML_ENTITY`, `ENC_DOUBLE`,
  `ENC_PERCENT`, `ESC_QUOTE`, `ESC_NEWLINE`, `ESC_UNICODE`, `MOJIBAKE`,
  `HTML_TAG`, `CTRL_CHAR`, `DOUBLE_SPACE`. These are encoding/escaping
  damage in plain-text fields; URLs are never touched.
- **Text, report-only:** `QUOTE_MIX` (straight and curly quotes in one
  field — may be quoted material; ask before normalizing) and
  `UNSUPPORTED_MARKUP` (markup prose fields can't render; only `**bold**`,
  `[text](url)`, `[[topic-id]]` are supported). Fix these one at a time
  with the matching `update_*` tool, showing the user the wording first.
- **Structure (never auto-fixed):** `POINT_NO_CITATION` (research and add
  a reference, or ask), `REF_ORPHAN` (cite it from a point/perspective or
  ask whether to delete the draft), `PERSPECTIVE_NEAR_DUP` (show both;
  merging is the user's call), `PUBLISHED_WITH_DRAFT_CHILD` (the child is
  invisible to readers; ask whether to publish it with `set_status` or
  leave it in the review queue).
- **Staleness (never auto-fixed):** `STALE_DATE` — a point whose as-of date is
  older than `staleDays` (default 90; pass it when the user gives a horizon),
  which is exact, or an "as of" date or pending/trial language in another
  field, which is a guess from wording (`low`). `POINT_NO_DATE` — a point that
  can stop being true and has no as-of date. Verify against a fresh source with
  `research_topic` or `search_documents` before suggesting an update;
  a stale flag is a prompt to check, not proof the text is wrong.

## Rules

- Everything stays in its current status: fixes never publish, so readers see
  a repair to a published entry only once the user publishes it
  (`compare_to_live` shows what is waiting). Only call
  `publish_topic`/`set_status` when the user explicitly asks.
- Present large results as counts plus lines, not prose summaries of each
  entry. If the user only wants one topic fixed, scope with `ids` rather
  than auditing everything and filtering yourself.
- If `apply_audit_fixes` reports skips (a field changed since the audit),
  re-run the dry run for that scope instead of retrying blindly.
