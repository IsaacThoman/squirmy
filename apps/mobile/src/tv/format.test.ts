import { describe, expect, it } from 'vitest';
import { cleanA11yLabel, genreTitle, songCountSentence } from './format';

describe('genreTitle', () => {
  it('capitalizes lowercase server genre names into Title Case', () => {
    expect(genreTitle('rock')).toBe('Rock');
    expect(genreTitle('dream pop')).toBe('Dream Pop');
    expect(genreTitle('indie folk')).toBe('Indie Folk');
    expect(genreTitle('  ambient   electronic  ')).toBe('Ambient Electronic');
    expect(genreTitle('')).toBe('');
    expect(genreTitle('   ')).toBe('');
  });

  it('preserves well-known music acronyms and stylizations', () => {
    expect(genreTitle('r&b')).toBe('R&B');
    expect(genreTitle('edm')).toBe('EDM');
    expect(genreTitle('dj')).toBe('DJ');
    expect(genreTitle('uk garage')).toBe('UK Garage');
    expect(genreTitle('us rap')).toBe('US Rap');
    expect(genreTitle('j-pop')).toBe('J-Pop');
    expect(genreTitle('k-pop')).toBe('K-Pop');
    expect(genreTitle('c-pop')).toBe('C-Pop');
    expect(genreTitle('hip-hop')).toBe('Hip-Hop');
    expect(genreTitle('lo-fi')).toBe('Lo-Fi');
    expect(genreTitle('synth-pop')).toBe('Synth-Pop');
    expect(genreTitle('post-punk')).toBe('Post-Punk');
    expect(genreTitle('nu-disco')).toBe('Nu-Disco');
    expect(genreTitle('trip-hop')).toBe('Trip-Hop');
    expect(genreTitle('drum & bass')).toBe('Drum & Bass');
    expect(genreTitle('d&b')).toBe('D&B');
    expect(genreTitle('mpb')).toBe('MPB');
    expect(genreTitle('idm')).toBe('IDM');
    expect(genreTitle('ebm')).toBe('EBM');
    expect(genreTitle('ost')).toBe('OST');
  });

  it('handles hyphenated words, slashes and ampersands cleanly', () => {
    expect(genreTitle('singer-songwriter')).toBe('Singer-Songwriter');
    expect(genreTitle('alt-rock')).toBe('Alt-Rock');
    expect(genreTitle('rock/pop')).toBe('Rock/Pop');
    expect(genreTitle('r&b/soul')).toBe('R&B/Soul');
    expect(genreTitle('hip-hop/rap')).toBe('Hip-Hop/Rap');
    expect(genreTitle('jazz & soul')).toBe('Jazz & Soul');
    expect(genreTitle('rock & roll')).toBe('Rock & Roll');
    expect(genreTitle('drum-and-bass')).toBe('Drum-and-Bass');
  });

  it('keeps minor words lowercase unless they start the title or a slash segment', () => {
    expect(genreTitle('sound of the 90s')).toBe('Sound of the 90s');
    expect(genreTitle('the blues')).toBe('The Blues');
    expect(genreTitle('songs for a rainy day')).toBe('Songs for A Rainy Day');
    expect(genreTitle('music in the park')).toBe('Music in the Park');
    expect(genreTitle('live at the apollo')).toBe('Live at the Apollo');
    expect(genreTitle('best by far')).toBe('Best by Far');
    expect(genreTitle('back to back on vinyl')).toBe('Back to Back on Vinyl');
    expect(genreTitle('rock / the blues')).toBe('Rock / The Blues');
  });

  it('preserves intentionally mixed-case tokens while capitalizing lowercase ones', () => {
    expect(genreTitle('NuMetal')).toBe('NuMetal');
    expect(genreTitle('iPop')).toBe('iPop');
    expect(genreTitle('SynthWave')).toBe('SynthWave');
    expect(genreTitle('dark SynthWave')).toBe('Dark SynthWave');
    expect(genreTitle('Jazz & Soul')).toBe('Jazz & Soul');
    expect(genreTitle('90s rock')).toBe('90s Rock');
    expect(genreTitle("'80s pop")).toBe("'80s Pop");
    expect(genreTitle('game (ost)')).toBe('Game (OST)');
  });
});

describe('cleanA11yLabel', () => {
  it('joins truthy parts with single spaces and drops empty values', () => {
    expect(cleanA11yLabel(['Save', '', 'to library'])).toBe('Save to library');
    expect(cleanA11yLabel(['Save', null, undefined, false, '  ', 'to library'])).toBe('Save to library');
    expect(cleanA11yLabel(['Save', 'Blue Hour', 'to library'])).toBe('Save Blue Hour to library');
  });

  it('collapses repeated internal whitespace', () => {
    expect(cleanA11yLabel(['Save  to   library'])).toBe('Save to library');
    expect(cleanA11yLabel(['  Remove  ', '  Song   A ', '  from library  '])).toBe('Remove Song A from library');
  });

  it('returns an empty string when no non-empty parts remain', () => {
    expect(cleanA11yLabel([])).toBe('');
    expect(cleanA11yLabel([null, undefined, false, '', '   '])).toBe('');
  });
});

describe('songCountSentence', () => {
  it('formats singular, plural and incomplete counts in sentence case', () => {
    expect(songCountSentence(0)).toBe('0 songs');
    expect(songCountSentence(1)).toBe('1 song');
    expect(songCountSentence(1, false)).toBe('1 song');
    expect(songCountSentence(1, true)).toBe('1+ songs');
    expect(songCountSentence(12)).toBe('12 songs');
    expect(songCountSentence(60, true)).toBe('60+ songs');
    expect(songCountSentence(1234)).toBe('1,234 songs');
    expect(songCountSentence(1234, true)).toBe('1,234+ songs');
  });
});
