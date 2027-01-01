import { BadRequestException } from '@nestjs/common';
import { childrenOf, citationsOf, CONTENT_TRAITS, ENTITY_DEFS, type EntityName, type Reference, reviseBoth, versionsOf } from '@greed/domain';
import { ReferenceInputDto } from '../content.dto.js';
import { type AnyItem, defineEntity, type Effect, versionEffects } from '../entity.js';
import { compactTopicView } from './compact.js';

export const referenceSpec = defineEntity<Reference, ReferenceInputDto>({
  def: ENTITY_DEFS.reference,
  dto: ReferenceInputDto,
  route: 'references',

  fields: (input, { index, existing }) => {
    const verdict = input.verdict?.trim() || undefined;
    const viralClaim = input.viralClaim === true;
    if (viralClaim && !verdict) throw new BadRequestException('A viral claim needs a verdict: one line on what the record shows');
    if (!viralClaim && verdict) throw new BadRequestException('A verdict only goes with a viral claim; set viralClaim too');
    // Viral claims are cited and answered, never embedded; evidence already attached means this is a real source.
    if (viralClaim && existing && (index.snapshot.attachments ?? []).flatMap(versionsOf).some((a) => a.referenceId === existing.id)) {
      throw new BadRequestException('This reference has archived evidence attached, so it cannot be marked a viral claim');
    }
    return {
      label: input.label.trim(),
      url: input.url?.trim() || undefined,
      publishedOn: input.publishedOn || undefined,
      excerpt: input.excerpt?.trim() || undefined,
      note: input.note?.trim() || undefined,
      viralClaim: viralClaim || undefined,
      verdict,
    };
  },

  /** Deleting a source unlinks it from everything on its topic that cited it, and drops the rows that were evidence for it. */
  onDelete: (reference, { index, by, now }) => {
    const view = index.view(reference.topicId);
    if (!view) return [];
    return [{ type: 'topic' as EntityName, item: view.topic as AnyItem }, ...childrenOf(view)].flatMap(({ type, item }): Effect[] => {
      const { supports, mapCitations } = CONTENT_TRAITS[type];
      // An archived file stays: it is content-addressed, may back another row, and is evidence worth keeping.
      if (supports) return versionEffects(type, item, (v) => !supports(v).includes(reference.id));
      if (!mapCitations || !versionsOf(item).some((v) => citationsOf(type, v).includes(reference.id))) return [];
      const uncite = (v: AnyItem) => ({ ...mapCitations(v, (ids) => ids.filter((id) => id !== reference.id)), updatedAt: now, updatedBy: by });
      return [{ put: { entity: type, item: reviseBoth<AnyItem>(item, uncite) } }];
    });
  },

  present: (reference, { index }) => index.view(reference.topicId),

  mcp: {
    create: {
      name: 'add_reference',
      description:
        'Attach a source to a topic, as a draft. Returns the topic with the new reference’s id. Prefer primary sources and give the URL whenever one exists.',
    },
    update: {
      description: 'Fix or complete a reference, e.g. add the missing URL. Only the fields you pass change.',
    },
    deleteDraft: true,
    fields: {
      label: 'Publication or document, e.g. "Washington Post" or "DOJ press release".',
      url: 'https URL.',
      publishedOn: 'YYYY, YYYY-MM or YYYY-MM-DD.',
      excerpt: 'A short quote from the source supporting the claim.',
      note: 'e.g. "paywalled", "archived copy".',
      viralClaim: 'True for a circulating claim (a viral screenshot or post). It is cited and answered with a verdict, never embedded or attached.',
      verdict: 'Required with viralClaim: one line on what the record shows about the claim.',
    },
    result: (view, item) => ({ ...compactTopicView(view), added: item }),
  },
});
