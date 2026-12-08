import { fieldInfo, formatTotalDuration, isDraftGroup, plural, toCondition, type Draft, type DraftCondition } from '@squirmy/client-core';
import type { SmartPlaylistRules } from '@squirmy/contracts';

/** What the editor says of how many songs the rules find, as the web's dialog does. */
export function matchCountLabel(rules: SmartPlaylistRules | null, preview: { trackCount: number; durationMs: number } | undefined, failed: boolean): string {
  if (!rules) return 'Finish the rules to see what matches';
  if (preview) return preview.trackCount ? `${plural(preview.trackCount, 'song')}, ${formatTotalDuration(preview.durationMs)}` : 'No songs match yet';
  return failed ? 'Couldn’t count the songs' : 'Counting songs…';
}

/** How many conditions the draft holds, groups' included: the server takes at most `SMART_CONDITION_LIMIT`. */
export function conditionCount(draft: Draft): number {
  return draft.rules.reduce((sum, rule) => sum + (isDraftGroup(rule) ? rule.conditions.length : 1), 0);
}

/** What a rule's field says under itself while the rule can't be used yet: a missing value, or one in the wrong form. */
export type FieldHint = { text: string; error: boolean };

const needed: FieldHint = { text: 'Needed to finish this rule', error: false };
const number = /^\d+(\.\d+)?$/;

/**
 * Where an unfinished rule needs finishing (its value, or the end of a range), said at that
 * field: "Needed" while it is empty, in `error` once what is typed can't be read. Nothing for a
 * rule that is complete.
 */
export function conditionHints(condition: DraftCondition): { value?: FieldHint; to?: FieldHint } {
  if (toCondition(condition)) return {};
  const value = condition.value.trim();
  const info = fieldInfo[condition.field];
  switch (info.kind) {
    case 'text':
      return { value: needed };
    case 'number': {
      if (!value) return { value: needed };
      if (!number.test(value)) return { value: { text: 'Enter a number', error: true } };
      const to = condition.to.trim();
      if (!to) return { to: needed };
      if (!number.test(to)) return { to: { text: 'Enter a number', error: true } };
      return { to: { text: 'At least the first number', error: true } };
    }
    case 'date':
      if (!value) return { value: needed };
      return condition.op === 'inLast' || condition.op === 'notInLast'
        ? { value: { text: 'Enter a whole number', error: true } }
        : { value: { text: 'Enter a date as YYYY-MM-DD', error: true } };
    default:
      return {};
  }
}

/**
 * Why the editor can't save yet, for the line beside Save (which stays disabled until then):
 * the name first, then the rules (named by their number, as their cards are), then the limit.
 * Null when it can save.
 */
export function saveBlocker(draft: Draft, { name, incomplete, badLimit }: { name: string; incomplete: ReadonlySet<string>; badLimit: boolean }): string | null {
  if (!name.trim()) return 'Name the playlist to save';
  const numbers = draft.rules.flatMap((rule, index) => isDraftGroup(rule)
    ? rule.conditions.flatMap((condition, inner) => (incomplete.has(condition.key) ? [`${index + 1}.${inner + 1}`] : []))
    : incomplete.has(rule.key) ? [`${index + 1}`] : []);
  if (numbers.length === 1) return `Finish rule ${numbers[0]} to save`;
  if (numbers.length > 1) return `Finish rules ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)} to save`;
  if (badLimit) return 'Make the limit a whole number to save';
  return null;
}
