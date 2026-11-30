import { describe, expect, it } from 'vitest';
import { artistFacts } from './artistFacts';

const artist = { disambiguation: '60s band from the UK', genres: ['Rock', 'Pop', 'Folk'], releaseCount: 12, ownedReleaseCount: 3 };
const member = { role: 'member' as const, canAcquire: false };

describe('artistFacts', () => {
  it('joins the facts with a single-spaced dot, leading with Artist on the phone', () => {
    expect(artistFacts(artist, { blocked: false, placeholder: false, viewer: null, lead: true })).toMatch(/^Artist · 60s band from the UK · Rock · Pop/);
    expect(artistFacts(artist, { blocked: false, placeholder: true, viewer: null, lead: false })).toBe('60s band from the UK · Rock · Pop');
  });

  it('says a blocked artist is blocked', () => {
    expect(artistFacts(artist, { blocked: true, placeholder: true, viewer: null, lead: true })).toBe('Artist · Blocked · 60s band from the UK · Rock · Pop');
    expect(artistFacts(artist, { blocked: true, placeholder: true, viewer: null, lead: false })).toBe('Blocked · 60s band from the UK · Rock · Pop');
  });

  it('says how much of the discography plays for someone who may not fetch music, once the artist has loaded', () => {
    expect(artistFacts(artist, { blocked: false, placeholder: false, viewer: member, lead: false })).toBe('60s band from the UK · Rock · Pop · 3 of 12 releases available');
  });
});
