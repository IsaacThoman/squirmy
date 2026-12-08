import { argbFromHex, Hct } from '@material/material-color-utilities';
import { describe, expect, it } from 'vitest';
import { chromeSurfaces } from './chromeColors';
import { contrast } from './contrast';
import { coverSwatches, pageMesh, readableUnder } from './coverPalette';
import { artworkSeed, schemeFromSeed } from './scheme';

/** Demo covers' ThumbHashes: Pale Fruit, Afterglow Drive (Night Drive), Sleep Cycles, Red Mesa, the sepia map. */
const covers = [
  'MugFDwZKOqhbmXZghphopkhr90M5OngA', 'kDcKJwgnh4iKhYiAikenh4iIeKAYZ4sA', 'i9YFFwIHh3iIiIeBeYaIh2eHdo/4+IcP',
  'UnkOJwhHmGeLd3eAeYWHmGeFdZgIp4kA', '8xgCDwAGOGiWh3hhlJeHOHiIB6gmkGsD',
];
const hct = (hex: string) => Hct.fromInt(argbFromHex(hex.slice(0, 7)));

describe('bottom chrome over a page', () => {
  it('puts the navigation bar on the page’s ground and the capsule a readable step off it, in the page’s hue', () => {
    for (const thumbhash of covers) {
      for (const dark of [false, true]) {
        const scheme = schemeFromSeed(artworkSeed({ thumbhash, color: null })!, dark, 'content');
        const mesh = pageMesh(coverSwatches(thumbhash), { hue: 0, chroma: 0 }, dark, readableUnder(scheme));
        const { surfaceContainer, surfaceContainerHigh } = chromeSurfaces(mesh.bottom, scheme, dark);
        expect(surfaceContainer).toBe(mesh.bottom.toUpperCase());
        const ground = hct(surfaceContainer), card = hct(surfaceContainerHigh);
        // Lighter in dark, deeper in light: the capsule floats over the bar.
        expect(dark ? card.tone - ground.tone : ground.tone - card.tone).toBeGreaterThan(3);
        if (ground.chroma > 6) expect(Math.min(Math.abs(card.hue - ground.hue), 360 - Math.abs(card.hue - ground.hue))).toBeLessThan(10);
        for (const surface of [surfaceContainer, surfaceContainerHigh]) {
          expect(contrast(scheme.onSurface, surface)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(scheme.onSurfaceVariant, surface)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(scheme.primary, surface)).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });
});
