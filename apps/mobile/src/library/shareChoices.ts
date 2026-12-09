import type { ShareExpiry } from '@squirmy/contracts';
import { titleCase } from '../dialogButtons';

/** How long a public link works: the web dialog's choices, in its words. */
export const shareExpiryChoices: { label: string; expiresIn: ShareExpiry }[] = [
  { label: '1 day', expiresIn: '1d' },
  { label: '7 days', expiresIn: '7d' },
  { label: '30 days', expiresIn: '30d' },
  { label: 'Until I revoke it', expiresIn: 'never' },
];

/** A choice as iOS's Share submenu names it, in title case: "For 7 Days", "Until I Revoke It". */
export function sheetChoice(choice: { label: string; expiresIn: ShareExpiry }): string {
  return titleCase(choice.expiresIn === 'never' ? choice.label : `For ${choice.label}`);
}
