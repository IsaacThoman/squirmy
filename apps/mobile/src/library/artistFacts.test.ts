import type { ArtistDetail } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { artistFacts, releaseSummary } from './artistFacts';

const artist = { disambiguation: '60s band from the UK', genres: ['Rock', 'Pop', 'Folk'], releaseCount: 12, ownedReleaseCount: 3 };
const member = { role: 'member' as const, canAcquire: false };

describe('artistFacts', () => {
  it('joins the facts with a single-spaced dot', () => {
    expect(artistFacts(artist, { blocked: false, placeholder: true, viewer: null })).toBe('60s band from the UK · Rock · Pop');
  });

  it('says a blocked artist is blocked', () => {
    expect(artistFacts(artist, { blocked: true, placeholder: true, viewer: null })).toBe('Blocked · 60s band from the UK · Rock · Pop');
  });

  it('says how much of the discography plays for someone who may not fetch music, once the artist has loaded', () => {
    expect(artistFacts(artist, { blocked: false, placeholder: false, viewer: member })).toBe('60s band from the UK · Rock · Pop · 3 of 12 releases available');
  });
});

const section = (key: ArtistDetail['sections'][number]['key'], total: number) => ({ key, total });

describe('releaseSummary', () => {
  it('counts the artist’s own releases by kind, in the page’s order', () => {
    expect(releaseSummary({ sections: [section('album', 4), section('ep', 1), section('single', 3), section('appears_on', 9)] }))
      .toBe('4 albums · 1 EP · 3 singles');
  });

  it('names one of a kind in the singular and keeps the first three kinds', () => {
    expect(releaseSummary({ sections: [section('album', 1), section('live', 2), section('compilation', 1), section('soundtrack', 5)] }))
      .toBe('1 album · 2 live albums · 1 compilation');
  });

  it('groups the thousands of a long discography', () => {
    expect(releaseSummary({ sections: [section('album', 6169)] })).toBe('6,169 albums');
  });

  it('has nothing to say for an artist who only appears on others’ releases', () => {
    expect(releaseSummary({ sections: [section('appears_on', 2)] })).toBeNull();
    expect(releaseSummary({ sections: [] })).toBeNull();
  });
});
