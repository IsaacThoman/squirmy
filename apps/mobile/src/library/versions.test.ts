import { DEFAULT_AUDIO_FORMATS, type AcquirableFormat, type AlbumVersion } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AlbumNavProps } from './AlbumButtons';
import { versionsButton } from './versions';

const releaseA = '00000000-0000-4000-8000-000000000101';
const releaseB = '00000000-0000-4000-8000-000000000102';

const lp: AlbumVersion = {
  id: `${releaseA}:hi_res_lossless`, title: 'The Dark Side of the Moon', disambiguation: null,
  releaseDate: '1973-03-01', country: 'GB', label: 'Harvest', catalogNumber: 'SHVL 804', format: '12" Vinyl', identified: true,
  trackCount: 10, ownedTrackCount: 10, quality: { tier: 'hi_res_lossless', codec: 'flac', sampleRate: 96_000, bitDepth: 24, bitrate: 3_000_000 },
};
const remaster: AlbumVersion = {
  ...lp, id: `${releaseB}:lossy`, disambiguation: '2011 remaster', releaseDate: '2011-09-26', format: 'CD',
  label: null, catalogNumber: null, country: null, ownedTrackCount: 9, quality: { tier: 'lossy', codec: 'mp3', sampleRate: 44_100, bitDepth: null, bitrate: 320_000 },
};
const aac: AlbumVersion = {
  id: `${releaseA}:lossy`, title: 'Ö', disambiguation: null,
  releaseDate: '2026-03-20', country: 'XW', label: 'Ninja Tune', catalogNumber: null, format: 'Digital Media', identified: true,
  trackCount: 11, ownedTrackCount: 10, quality: { tier: 'lossy', codec: 'aac', sampleRate: 44_100, bitDepth: null, bitrate: 320_000 },
};
const atmos: AlbumVersion = {
  ...aac, id: `${releaseA}:dolby_atmos`, ownedTrackCount: 11,
  quality: { tier: 'dolby_atmos', codec: 'eac3', sampleRate: 48_000, bitDepth: null, bitrate: 773_000 },
};

const album = { title: 'The Dark Side of the Moon', ownedVersions: [lp, remaster], versionId: null, canAcquireFormats: false };
const idle = { busy: false, failed: false };
const requester = { role: 'member' as const, canAcquire: true };

const shown = (button: AlbumNavProps | false) => {
  if (!button) throw new Error('No Versions button');
  return button;
};

describe('the album page’s Audio Format choices', () => {
  it('shows from two versions or when on-demand formats are available', () => {
    expect(versionsButton({ ...album, ownedVersions: [lp] }, idle, () => undefined)).toBe(false);
    expect(shown(versionsButton(album, idle, () => undefined)).icon).toBe('square.stack');
    expect(shown(versionsButton({ ...album, ownedVersions: [], canAcquireFormats: true }, idle, () => undefined, { viewer: requester })).icon).toBe('square.stack');
  });

  it('groups single-edition formats under Stereo and Spatial without repeating release metadata', () => {
    const formats: AcquirableFormat[] = [
      { tier: 'lossless', versionId: `${releaseA}:lossless`, label: null, quality: { tier: 'lossless', codec: 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null }, trackCount: 11, ownedTrackCount: 0, missingTrackCount: 11, inFlight: false },
      { tier: 'lossy', versionId: aac.id, label: null, quality: aac.quality, trackCount: 11, ownedTrackCount: 10, missingTrackCount: 1, inFlight: false },
      { tier: 'dolby_atmos', versionId: atmos.id, label: null, quality: atmos.quality, trackCount: 11, ownedTrackCount: 11, missingTrackCount: 0, inFlight: false },
    ];
    const [automatic, stereo, spatial] = shown(versionsButton(
      { title: 'Ö', ownedVersions: [aac, atmos], versionId: null, canAcquireFormats: true },
      idle,
      () => undefined,
      { viewer: requester, formats },
    )).choices!;
    expect(automatic!.heading).toBe('Plays by default');
    expect(automatic!.options.map(({ title, subtitle, checked }) => ({ title, subtitle, checked })))
      .toEqual([{ title: 'Automatic', subtitle: 'Best stereo', checked: true }]);
    expect(stereo!.heading).toBe('Stereo');
    expect(stereo!.options.map(({ title, subtitle }) => ({ title, subtitle }))).toEqual([
      { title: 'Lossless', subtitle: 'FLAC · 16-bit/44.1 kHz · On demand' },
      { title: 'AAC', subtitle: '320 kbps · 10 of 11 on server' },
    ]);
    expect(spatial!.heading).toBe('Spatial');
    expect(spatial!.options.map(({ title, subtitle }) => ({ title, subtitle }))).toEqual([
      { title: 'Dolby Atmos', subtitle: 'E-AC-3 · 773 kbps · On server' },
    ]);
  });

  it('says how Automatic chooses by the account\'s format order', () => {
    const owned = { title: 'Ö', ownedVersions: [aac, atmos], versionId: null, canAcquireFormats: false };
    const automatic = (options: Parameters<typeof versionsButton>[3]) => shown(versionsButton(owned, idle, () => undefined, options)).choices![0]!.options[0]!.subtitle;
    expect(automatic({ audioFormats: DEFAULT_AUDIO_FORMATS })).toBe('Your format order');
    expect(automatic({ audioFormats: [
      { tier: 'hi_res_lossless', acquireOnDemand: true }, { tier: 'lossless', acquireOnDemand: true },
      { tier: 'lossy', acquireOnDemand: true }, { tier: 'dolby_atmos', acquireOnDemand: false },
    ] })).toBe('Best stereo');
    expect(automatic({ audioFormats: [
      { tier: 'dolby_atmos', acquireOnDemand: false }, { tier: 'hi_res_lossless', acquireOnDemand: true },
      { tier: 'lossless', acquireOnDemand: true }, { tier: 'lossy', acquireOnDemand: true },
    ] })).toBe('Best available');
  });

  it('groups multiple editions by release heading', () => {
    const [automatic, editionA, editionB] = shown(versionsButton(album, idle, () => undefined)).choices!;
    expect(automatic!.heading).toBe('Plays by default');
    expect(editionA!.heading).toBe('1973 · 12" Vinyl · Harvest · SHVL 804 · GB');
    expect(editionA!.options.map(({ title, subtitle }) => ({ title, subtitle }))).toEqual([
      { title: 'Hi-Res Lossless', subtitle: 'FLAC · 24-bit/96 kHz' },
    ]);
    expect(editionB!.heading).toBe('2011 remaster · 2011 CD');
    expect(editionB!.options.map(({ title, subtitle }) => ({ title, subtitle }))).toEqual([
      { title: 'MP3', subtitle: '320 kbps · 9 of 10 on server' },
    ]);
  });

  it('checks the pick and names it to VoiceOver; an unheld tier stays checked', () => {
    const picked = shown(versionsButton({ ...album, versionId: remaster.id }, idle, () => undefined));
    expect(picked.label).toBe('Audio format for The Dark Side of the Moon, MP3');
    expect(picked.choices!.flatMap(group => group.options).filter(option => option.checked).map(option => option.id)).toEqual([remaster.id]);
    const unheld = shown(versionsButton({ ...album, versionId: '00000000-0000-4000-8000-000000000199:lossless' }, idle, () => undefined));
    expect(unheld.label).toBe('Audio format for The Dark Side of the Moon, Lossless');
    expect(unheld.choices!.flatMap(group => group.options).filter(option => option.checked).map(option => option.title)).toEqual(['Lossless']);
  });

  it('picks an owned version, an on-demand format, or Automatic, and does nothing for the active one', () => {
    const choose = vi.fn();
    const formats: AcquirableFormat[] = [
      { tier: 'lossless', versionId: `${releaseA}:lossless`, label: null, quality: { tier: 'lossless', codec: 'flac', sampleRate: 44_100, bitDepth: 16, bitrate: null }, trackCount: 11, ownedTrackCount: 0, missingTrackCount: 11, inFlight: false },
    ];
    const [automatic, stereo] = shown(versionsButton(
      { title: 'Ö', ownedVersions: [aac, atmos], versionId: aac.id, canAcquireFormats: true },
      idle,
      choose,
      { viewer: requester, formats },
    )).choices!;
    stereo!.options[1]!.onPress(); // already checked AAC
    expect(choose).not.toHaveBeenCalled();
    stereo!.options[0]!.onPress(); // on-demand Lossless
    automatic!.options[0]!.onPress(); // Automatic
    expect(choose.mock.calls).toEqual([[{ versionId: `${releaseA}:lossless` }], [null]]);
  });

  it('adds a retry button when checking on-demand formats failed', () => {
    const retry = vi.fn();
    const groups = shown(versionsButton(album, idle, () => undefined, { formatsError: true, onRetryFormats: retry })).choices!;
    const last = groups.at(-1)!.options[0]!;
    expect(last.title).toBe('Retry checking formats');
    last.onPress();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('spins while a pick is on its way, and says so when the server refused it', () => {
    expect(shown(versionsButton(album, { busy: true, failed: false }, () => undefined)).busy).toBe(true);
    const failed = shown(versionsButton(album, { busy: false, failed: true }, () => undefined));
    expect(failed).toMatchObject({ icon: 'exclamationmark.circle', failed: true, label: 'Couldn’t change the format of “The Dark Side of the Moon”. Try again.' });
    expect(failed.choices).toHaveLength(3);
  });
});
