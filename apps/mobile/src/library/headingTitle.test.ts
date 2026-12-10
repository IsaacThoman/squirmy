import { describe, expect, it } from 'vitest';
import { headingTitle } from './headingTitle';

describe('headingTitle', () => {
  it('title-cases the server’s section titles', () => {
    expect(headingTitle('Made for you')).toBe('Made for You');
    expect(headingTitle('Your top artists')).toBe('Your Top Artists');
    expect(headingTitle('Most played')).toBe('Most Played');
    expect(headingTitle('New on this server')).toBe('New on This Server');
    expect(headingTitle('Recently added')).toBe('Recently Added');
  });

  it('keeps a name inside a title as it is written', () => {
    expect(headingTitle('Similar to Magdalena Bay')).toBe('Similar to Magdalena Bay');
    expect(headingTitle('Similar to bôa')).toBe('Similar to bôa');
    expect(headingTitle('Similar to The Orchard')).toBe('Similar to The Orchard');
    expect(headingTitle('Similar to new order')).toBe('Similar to new order');
  });

  it('keeps an empty title empty', () => {
    expect(headingTitle('')).toBe('');
  });
});
