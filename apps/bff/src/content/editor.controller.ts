import { Body, Controller, Get, Inject, Post, Query, UseGuards } from '@nestjs/common';
import { type LinkCheckStore, urlUses } from '@greed/domain';
import { CurrentUser } from '@bubltec/mycota-auth';
import { type Editor, EditorGuard, editorName } from '../auth/editor.guard.js';
import { LINK_CHECKS } from '../links/link-check.store.js';
import { ContentService } from './content.service.js';
import { ItemRefDto, SetStatusDto } from './content.dto.js';

/**
 * Editor endpoints that span entity types. Per-entity create/update/delete/publish
 * are generated from the entity specs (see crud.controller.ts).
 */
@Controller()
@UseGuards(EditorGuard)
export class EditorController {
  constructor(
    private readonly content: ContentService,
    @Inject(LINK_CHECKS) private readonly checks: LinkCheckStore,
  ) {}

  /** The review queue: every draft and every edit waiting on something published, newest first. */
  @Get('drafts')
  async drafts() {
    return (await this.content.index(true)).drafts();
  }

  /** The last check of each cited address, on the whole record or one topic. An address never checked is absent. */
  @Get('link-checks')
  async linkChecks(@Query('topicId') topicId?: string) {
    const [{ snapshot }, checks] = await Promise.all([this.content.index(true), this.checks.loadAll()]);
    const cited = new Set(urlUses(snapshot).filter((u) => !topicId || u.topicId === topicId).map((u) => u.url));
    return checks.filter((c) => cited.has(c.url));
  }

  @Post('status')
  setStatus(@Body() body: SetStatusDto, @CurrentUser() user: Editor) {
    return this.content.setStatus(body, editorName(user));
  }

  /** Drops the edit waiting on a published item. */
  @Post('discard')
  async discard(@Body() { type, id }: ItemRefDto, @CurrentUser() user: Editor) {
    await this.content.discardEdits(type, { id }, editorName(user));
    return { discarded: id };
  }
}
