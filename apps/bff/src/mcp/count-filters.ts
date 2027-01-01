import { countedTypes, type TopicSummary } from '@greed/domain';
import { type Args, optionalCount } from './args.js';

/** `minReferences` and `maxReferences`, and the same pair for every other type a topic summary counts. */
const countFilters = () =>
  countedTypes().map(({ collection, plural }) => {
    const suffix = collection[0]!.toUpperCase() + collection.slice(1);
    return { collection, plural, min: `min${suffix}`, max: `max${suffix}` };
  });

/** The filters' input schema. */
export const countFilterSchema = (): Record<string, object> =>
  Object.fromEntries(
    countFilters().flatMap(({ plural, min, max }) => [
      [min, { type: 'integer', minimum: 0, description: `At least this many ${plural}.` }],
      [max, { type: 'integer', minimum: 0, description: `At most this many ${plural}; 0 finds topics with none.` }],
    ]),
  );

/** Whether a topic's counts are within every bound in the arguments. */
export function countFilter(args: Args): (counts: TopicSummary['counts']) => boolean {
  const bounds = countFilters().map(({ collection, min, max }) => ({
    collection,
    min: optionalCount(args, min) ?? 0,
    max: optionalCount(args, max) ?? Infinity,
  }));
  return (counts) => bounds.every(({ collection, min, max }) => counts[collection] >= min && counts[collection] <= max);
}
