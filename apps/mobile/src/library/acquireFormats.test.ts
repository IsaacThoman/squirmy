import { ApiError } from '@squirmy/client-core';
import type { AcquirableFormat } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { acquireFormatFailure, formatOption } from './acquireFormats';

const lossless: AcquirableFormat = {
  tier: 'lossless',
  quality: { tier: 'lossless', codec: 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null },
  trackCount: 10, ownedTrackCount: 0, missingTrackCount: 10, inFlight: false,
};

describe('additional format choices', () => {
  it('shows the quality and number of songs for a format the server needs', () => {
    expect(formatOption(lossless, false)).toEqual({
      tier: 'lossless', label: 'Lossless · FLAC 16-bit/44.1 kHz', detail: '10 songs', disabled: false,
    });
    expect(formatOption({ ...lossless, label: 'CD-quality FLAC', ownedTrackCount: 1, missingTrackCount: 9 }, false))
      .toMatchObject({ label: 'CD-quality FLAC', detail: '9 songs to fetch', disabled: false });
  });

  it('keeps owned and in-flight tiers visible and blocks selection while a request is pending', () => {
    expect(formatOption({ ...lossless, ownedTrackCount: 10, missingTrackCount: 0 }, false))
      .toMatchObject({ detail: 'On server', disabled: true });
    expect(formatOption({ ...lossless, inFlight: true }, false)).toMatchObject({ detail: 'Fetching…', disabled: true });
    expect(formatOption(lossless, true)).toMatchObject({ detail: '10 songs', disabled: true });
  });

  it.each([
    [new ApiError(404, 'not_available', 'No offer'), 'Lossless isn’t available for this album.'],
    [new ApiError(409, 'already_available', 'Already held'), 'Lossless is already on the server.'],
    [new Error('Network error'), 'Couldn’t fetch Lossless. Try again.'],
  ])('explains a request failure (%s)', (error, message) => {
    expect(acquireFormatFailure('Lossless', error)).toBe(message);
  });
});
