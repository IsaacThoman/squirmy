import { ApiError, acquirableFormatDetail, acquirableFormatLabel } from '@squirmy/client-core';
import type { AcquirableFormat } from '@squirmy/contracts';

export function formatOption(format: AcquirableFormat, busy: boolean) {
  return {
    tier: format.tier,
    label: acquirableFormatLabel(format),
    detail: acquirableFormatDetail(format),
    disabled: busy || format.missingTrackCount === 0 || format.inFlight,
  };
}

export type FormatOption = ReturnType<typeof formatOption>;

export function acquireFormatFailure(label: string, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'not_available') return `${label} isn’t available for this album.`;
    if (error.code === 'already_available') return `${label} is already on the server.`;
  }
  return `Couldn’t fetch ${label}. Try again.`;
}
