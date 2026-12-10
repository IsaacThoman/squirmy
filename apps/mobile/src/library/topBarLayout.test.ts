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

  // At rest the large title is in view, so the bar never names the page a second time.
  const opacityAt = (offset: number, [from, to]: readonly [number, number]) => Math.min(1, Math.max(0, (offset - from) / (to - from)));
  // A pushed page's back button is 8 under the status bar; its bar reaches 6 under the button.
  const navTop = top + 8;
  const pushedBar = pushedBarHeight(navTop);

  it('hides the title at rest on a genre’s grid, whose large title starts just under the bar', () => {
    // `CollectionGridPage`: the title 8 + 44 under the status bar, then its own 10.
    const contentTop = top + 8 + 44;
    const at = titleReveal(contentTop + 10, pushedBar, bandReveal(contentTop + 10, pushedBar));
    expect(opacityAt(0, at)).toBe(0);
    expect(opacityAt(-40, at)).toBe(0);
    expect(at[0]).toBeGreaterThanOrEqual(0);
    expect(opacityAt(at[1], at)).toBe(1);
  });

  it('hides the title at rest on Recently Added, whose content starts above the bar’s foot', () => {
    // `LibraryScreen` pushed from Home: the header 8 + 44 under the status bar, the title 4 inside it.
    const contentTop = top + 8 + 44;
    expect(contentTop).toBeLessThan(pushedBar);
    const at = titleReveal(contentTop + 4, pushedBar, bandReveal(contentTop, pushedBar));
    expect(opacityAt(0, at)).toBe(0);
    expect(at[1]).toBeGreaterThan(at[0]);
    expect(opacityAt(barFade, at)).toBe(1);
  });

  it('hides the title at rest even for a title already under the bar', () => {
    const at = titleReveal(40, pushedBar, bandReveal(40, pushedBar));
    expect(at).toEqual([0, barFade]);
  });

  it('keeps a tab’s own large title, one row under the bar, as it was', () => {
    const bar = rootBarHeight(top);
    const rowTop = top + 44 + 2;
    expect(titleReveal(rowTop + 4, bar, bandReveal(rowTop + 4, bar))).toEqual([0, barFade]);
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
