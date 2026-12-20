import { expect, it } from 'vitest';
import { changeSheetPath } from './sheetPath';

const settings = { path: ['settings'] };
const equalizer = { path: ['settings', 'equalizer'] };

it('keeps a covered page on the path and ignores a double tap on its link', () => {
  const pushed = changeSheetPath(settings, { type: 'push', page: 'equalizer' });
  expect(pushed).toEqual(equalizer);
  expect(changeSheetPath(pushed, { type: 'push', page: 'equalizer' })).toBe(pushed);
  expect(changeSheetPath(pushed, { type: 'disappear', page: 'settings' })).toBe(pushed);
});

it('retains the outgoing page through native and programmatic back transitions', () => {
  for (const to of [settings.path, undefined]) {
    const back = changeSheetPath(equalizer, { type: 'pop', to });
    expect(back).toEqual({ ...settings, leaving: 'equalizer' });
    expect(changeSheetPath(back, { type: 'pop', to: settings.path })).toBe(back);
    expect(changeSheetPath(back, { type: 'disappear', page: 'equalizer' })).toEqual(settings);
  }
});

it('keeps just the visible page when jumping back and ignores a late disappearance after another push', () => {
  const back = changeSheetPath(equalizer, { type: 'pop', to: [] });
  expect(back).toEqual({ path: [], leaving: 'equalizer' });
  const next = changeSheetPath(back, { type: 'push', page: 'downloads' });
  expect(next).toEqual({ path: ['downloads'] });
  expect(changeSheetPath(next, { type: 'disappear', page: 'equalizer' })).toBe(next);
});
