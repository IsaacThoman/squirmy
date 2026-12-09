import { describe, expect, it } from 'vitest';
import { bandReveal, barFade, estimateTitleWidth, pushedBarHeight, rootBarHeight, titleReveal, titleSides } from './topBarLayout';

// An iPhone 17 Pro: a 62-point status bar, 402 points across.
const top = 62;

describe('top bar heights', () => {
  it('reaches under a pushed page’s buttons, and one row under a tab’s status bar', () => {
    expect(pushedBarHeight(top + 6)).toBe(top + 6 + 44 + 6);
    expect(rootBarHeight(top)).toBe(top + 44);
  });
});

describe('bandReveal', () => {
  it('is fully in by the time content reaches the bar’s foot', () => {
    const bar = pushedBarHeight(top + 6);
    const [from, to] = bandReveal(bar + 30, bar);
    expect(to).toBe(30);
    expect(to - from).toBe(barFade);
  });

  it('is already in at rest when content starts right under the bar, which is the page’s colour there', () => {
    const bar = pushedBarHeight(top + 6);
    const [from, to] = bandReveal(bar + 4, bar);
    expect(from).toBeLessThan(0);
    expect(to).toBe(4);
  });

  it('waits for the text of content that starts under the bar', () => {
    expect(bandReveal(0, 112, 300)).toEqual([300 - barFade, 300]);
  });
});

describe('titleReveal', () => {
  it('fades the title in as the top of the page’s own title reaches the bar', () => {
    const band = bandReveal(130, 112);
    const [from, to] = titleReveal(220, 112, band);
    expect(to).toBe(220 - 112 + barFade / 2);
    expect(to - from).toBe(barFade);
  });

  it('brings the title in with the bar when the title is what the bar first meets', () => {
    // An artist's banner: the name at its foot is the first thing to reach the bar.
    const nameTop = 380;
    const band = bandReveal(0, 112, nameTop - 112);
    const [from, to] = titleReveal(nameTop, 112, band);
    expect(to - band[1]).toBeLessThanOrEqual(barFade / 2);
    expect(from - band[0]).toBeLessThanOrEqual(barFade / 2);
  });

  it('never shows the title before the bar', () => {
    const band = bandReveal(0, 112, 300);
    const [from, to] = titleReveal(200, 112, band);
    expect(from).toBeGreaterThanOrEqual(band[0]);
    expect(to).toBeGreaterThanOrEqual(band[1]);
  });
});

describe('titleSides', () => {
  it('centres a title that fits between the wider of the two ends', () => {
    // Back (44) on the left, three buttons (132) on the right.
    expect(titleSides(402, 16, 44, 132, 80)).toEqual({ left: 156, right: 156 });
  });

  it('uses all the room between the buttons for a title that does not fit centred', () => {
    expect(titleSides(402, 16, 44, 132, 160)).toEqual({ left: 68, right: 156 });
  });

  it('keeps to the gutter where there are no buttons', () => {
    expect(titleSides(402, 16, 0, 0, 60)).toEqual({ left: 16, right: 16 });
  });
});

describe('estimateTitleWidth', () => {
  it('counts wide characters as wider and grows with the text size', () => {
    expect(estimateTitleWidth('夜明けの', 1)).toBeGreaterThan(estimateTitleWidth('Pale', 1));
    expect(estimateTitleWidth('Pale Fruit', 1.2)).toBeGreaterThan(estimateTitleWidth('Pale Fruit', 1));
  });
});
