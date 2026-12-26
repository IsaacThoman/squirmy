import { describe, expect, it } from 'vitest';
import { artistLines, groupedControlsWidth, groupsPlayer, metadataHeight, rhythm, titleLines, tabletArtworkSize, tabletPaneTextStep, tabletPaneWidth } from './layout';

describe('metadataHeight', () => {
  it('leaves room for a one-line title and two lines under it (a status) at the default text size', () => {
    expect(metadataHeight(1)).toBe(76);
    expect(titleLines(1)).toBe(1);
    expect(titleLines(1.118)).toBe(1);
  });

  it('wraps the title from xxLarge on, rather than truncate it', () => {
    expect(titleLines(1.235)).toBe(2);
    expect(titleLines(1.353)).toBe(2);
    expect(metadataHeight(1.235)).toBe(Math.ceil(2 * 25 * 1.235 + 1 + 2 * 25 * 1.235));
  });

  it('stops growing at the display cap through the standard sizes', () => {
    expect(metadataHeight(1.353)).toBe(metadataHeight(1.3));
  });

  it('keeps growing at the accessibility sizes, three lines of title, so the artwork shrinks for them', () => {
    expect(titleLines(1.786)).toBe(3);
    expect(metadataHeight(1.786)).toBe(Math.ceil(3 * 25 * 1.786 + 1 + 2 * 25 * 1.786));
    expect(metadataHeight(3.1)).toBe(metadataHeight(2));
    expect(metadataHeight(3.1)).toBeGreaterThan(2 * metadataHeight(1.353) - 20);
  });
});

describe('artistLines', () => {
  it('uses the status space for long credits at standard size without moving the cover', () => {
    expect(artistLines(1, 460)).toBe(2);
    expect(metadataHeight(1, artistLines(1, 460))).toBe(76);
    expect(artistLines(1.353, 660)).toBe(2);
  });

  it('offers a third credit line at accessibility sizes only when the cover still fits', () => {
    for (const scale of [1.786, 2, 3.1]) {
      const fits = metadataHeight(scale, 3) + 144;
      expect(artistLines(scale, fits - 1)).toBe(2);
      expect(artistLines(scale, fits)).toBe(3);
      expect(metadataHeight(scale, artistLines(scale, fits))).toBe(fits - 144);
    }
  });
});

describe('rhythm', () => {
  it('spaces a 6.1-inch iPhone as Apple Music does', () => {
    expect(rhythm(852)).toEqual({ artworkGap: 16, buttonsTop: 22, buttonsBottom: 32, footerTop: 12 });
  });

  it('keeps that spacing on taller screens, where the artwork grows instead', () => {
    expect(rhythm(932)).toEqual(rhythm(852));
  });

  it('tightens in step with the height on shorter screens, down to an iPhone SE', () => {
    const mini = rhythm(812);
    const se = rhythm(667);
    expect(se).toEqual({ artworkGap: 8, buttonsTop: 8, buttonsBottom: 8, footerTop: 4 });
    expect(rhythm(568)).toEqual(se);
    for (const key of Object.keys(se) as (keyof typeof se)[]) {
      expect(mini[key]).toBeGreaterThan(se[key]);
      expect(mini[key]).toBeLessThanOrEqual(rhythm(852)[key]);
    }
  });
});

describe('tablet Now Playing', () => {
  it.each([[744, 1133], [834, 1194], [1024, 768], [1366, 1024]])('fits the pane and playback controls at %i × %i', (width, height) => {
    const pane = tabletPaneWidth(width, height, 1);
    expect(pane).toBeGreaterThanOrEqual(320);
    expect(pane).toBeLessThanOrEqual(680);
    expect(width - pane).toBeGreaterThanOrEqual(400);
  });

  it('uses the compact layout in narrow, short and larger-text windows that cannot fit both columns', () => {
    expect(tabletPaneWidth(600, 820, 1)).toBe(0);
    expect(tabletPaneWidth(1024, 420, 1)).toBe(0);
    expect(tabletPaneWidth(744, 1133, 2)).toBe(0);
    expect(tabletPaneWidth(834, 1194, 2)).toBeGreaterThanOrEqual(390);
  });

  it('gives an unfolded iPhone both columns, and folded and ordinary iPhones one', () => {
    // An iPhone Duo's inner window, less the clock's column in its trailing corner.
    const pane = tabletPaneWidth(951 - 84, 669, 1);
    expect(pane).toBeGreaterThanOrEqual(320);
    expect(867 - pane).toBeGreaterThanOrEqual(400);
    expect(tabletPaneWidth(867, 669, 3.571)).toBeGreaterThanOrEqual(390);
    for (const [width, height] of [[466, 678], [402, 874], [440, 956], [375, 667]] as const) {
      expect(tabletPaneWidth(width, height, 1)).toBe(0);
    }
  });

  it('leaves room for metadata and fits the artwork to its column, as large as the height allows', () => {
    expect(tabletArtworkSize(1024, 530, 60)).toBe(470);
    expect(tabletArtworkSize(410, 530, 60)).toBe(362);
    // Landscape: the height decides; the cover stays centred with the controls under it.
    expect(tabletArtworkSize(1366, 820, 60)).toBe(760);
    // Upright: as wide as the window's margins allow, up to the most it ever gets.
    expect(tabletArtworkSize(1032, 1200, 60)).toBe(900);
    expect(tabletArtworkSize(696, 1200, 60)).toBe(648);
    expect(tabletArtworkSize(400, 120, 140)).toBe(1);
  });
});

describe('tabletPaneTextStep', () => {
  it('sets the docked queue two sizes up, one in an iPad mini’s upright pane', () => {
    expect(tabletPaneTextStep(tabletPaneWidth(744, 1133, 1))).toBe(1);
    expect(tabletPaneTextStep(tabletPaneWidth(1032, 1376, 1))).toBe(2);
    expect(tabletPaneTextStep(tabletPaneWidth(1133, 744, 1))).toBe(2);
    expect(tabletPaneTextStep(tabletPaneWidth(1376, 1032, 1))).toBe(2);
  });
});

describe("Android's grouped player", () => {
  it('starts at a tablet or an unfolded foldable, never a phone held either way', () => {
    expect(groupsPlayer(411, 914)).toBe(false);
    expect(groupsPlayer(914, 411)).toBe(false);
    expect(groupsPlayer(673, 841)).toBe(true);
    expect(groupsPlayer(1280, 800)).toBe(true);
  });

  it('sets the controls as wide as the cover, but no narrower than a small phone’s, within the column', () => {
    expect(groupedControlsWidth(752, 800)).toBe(752);
    expect(groupedControlsWidth(200, 1280)).toBe(312);
    expect(groupedControlsWidth(352, 400)).toBe(352);
  });
});
