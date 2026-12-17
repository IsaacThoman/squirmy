import { describe, expect, it } from 'vitest';
import { sidebarMenuPress, sidebarPillLabel } from './sidebarModel';

describe('Menu on a tab’s first page', () => {
  it('collapses the open sidebar, whatever the screen under it would do', () => {
    expect(sidebarMenuPress({ open: true, owned: false, scrolled: false })).toBe('close');
    expect(sidebarMenuPress({ open: true, owned: true, scrolled: true })).toBe('close');
  });

  it('leaves the press to a screen with something of its own to close', () => {
    expect(sidebarMenuPress({ open: false, owned: true, scrolled: true })).toBe('owner');
  });

  it('scrolls a page back to its top before it opens the sidebar', () => {
    expect(sidebarMenuPress({ open: false, owned: false, scrolled: true })).toBe('scrollToTop');
    expect(sidebarMenuPress({ open: false, owned: false, scrolled: false })).toBe('open');
  });
});

describe('sidebarPillLabel', () => {
  it('formats clean spoken labels for the sidebar pill', () => {
    expect(sidebarPillLabel('Now Playing')).toBe('Now Playing, open the sidebar');
    expect(sidebarPillLabel('  Library  ')).toBe('Library, open the sidebar');
    expect(sidebarPillLabel('')).toBe('Open the sidebar');
    expect(sidebarPillLabel(null)).toBe('Open the sidebar');
  });
});
