import { describe, expect, it } from 'vitest';
import { titleAndCredit } from './titleCredit';

describe('titleAndCredit', () => {
  it('moves a featured artist from the title to the artist line', () => {
    expect(titleAndCredit('Corazón de Neón (feat. VELA)', 'Lumen')).toEqual({ title: 'Corazón de Neón', credit: 'Lumen feat. VELA' });
    expect(titleAndCredit('Night Walk [ft. Ana & Bo]', 'Sol')).toEqual({ title: 'Night Walk', credit: 'Sol feat. Ana & Bo' });
    expect(titleAndCredit('Glow (Featuring Rio)', 'Mara')).toEqual({ title: 'Glow', credit: 'Mara feat. Rio' });
  });

  it('keeps the credit as written when it already names them', () => {
    expect(titleAndCredit('Corazón de Neón (feat. VELA)', 'Lumen feat. VELA')).toEqual({ title: 'Corazón de Neón', credit: 'Lumen feat. VELA' });
  });

  it('leaves other brackets, and titles without a featured artist, alone', () => {
    expect(titleAndCredit('Goodnight, Goodnight', 'The Paper Lanterns')).toEqual({ title: 'Goodnight, Goodnight', credit: 'The Paper Lanterns' });
    expect(titleAndCredit('Tide (Night Mix)', 'Sol')).toEqual({ title: 'Tide (Night Mix)', credit: 'Sol' });
    expect(titleAndCredit('Defeat (Live)', 'Sol')).toEqual({ title: 'Defeat (Live)', credit: 'Sol' });
  });

  it('says only who is featured when there is no credit', () => {
    expect(titleAndCredit('Glow (feat. Rio)', '')).toEqual({ title: 'Glow', credit: 'feat. Rio' });
  });
});
