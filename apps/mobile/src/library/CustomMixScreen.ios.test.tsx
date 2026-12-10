// @vitest-environment jsdom
import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import { CustomMixForm } from './CustomMixScreen.ios';

type AlertButton = { text: string; onPress?: () => void };

const harness = {
  preventRemoveCallback: null as ((args: { repeat: () => void }) => void) | null,
  alertButtons: [] as AlertButton[],
  warn: vi.fn(),
  savedHandler: null as ((mix: unknown, created: boolean) => void) | null,
};

vi.mock('expo-router/react-navigation', () => ({
  // Mirrors expo-router's dev check (`useWarnOnStalePreventRemoveDev`): warns if `repeat` or
  // `disablePrevention` is called while `preventRemove` remains `true`.
  usePreventRemove: (preventRemove: boolean, callback: (args: { repeat: () => void }) => void) => {
    const [checked, setChecked] = useState(false);
    useEffect(() => {
      if (!checked) return;
      setChecked(false);
      if (preventRemove) harness.warn('stale preventRemove');
    }, [checked, preventRemove]);
    const disablePrevention = () => setChecked(true);
    harness.preventRemoveCallback = args => callback({
      repeat: () => {
        disablePrevention();
        args.repeat();
      },
    });
    return disablePrevention;
  },
}));
vi.mock('../dialog', () => ({
  showAlert: (_title: string, _message: string | undefined, buttons: AlertButton[]) => {
    harness.alertButtons = buttons;
  },
}));
vi.mock('@expo/ui/swift-ui', () => ({
  Button: () => null, Divider: () => null, HStack: () => null, Menu: () => null, ProgressView: () => null,
  Section: () => null, Slider: () => null, Spacer: () => null, SwipeActions: () => null, Text: () => null,
  TextField: () => null, Toggle: () => null, VStack: () => null, useNativeState: () => [0, vi.fn()],
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = () => ({});
  return {
    accessibilityHidden: mod, accessibilityLabel: mod, accessibilityValue: mod, disabled: mod, font: mod,
    foregroundStyle: mod, frame: mod, keyboardType: mod, lineLimit: mod, menuIndicator: mod,
    monospacedDigit: mod, multilineTextAlignment: mod,
  };
});
vi.mock('../data/queries', () => ({ useGenres: () => ({ data: [] }) }));
vi.mock('../native/Controls', () => ({ Symbol: () => null, TrackCover: () => null, hitShape: {}, plainButton: {} }));
vi.mock('../SheetStack', () => ({
  SheetLink: () => null,
  SheetPage: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  SheetStack: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  useSheetNavigation: () => ({ path: [], push: vi.fn() }),
}));
vi.mock('../SheetUI', () => ({ SheetAction: () => null, SheetPickerRow: () => null }));
vi.mock('../theme', () => ({ useColors: () => ({ text: '#fff', muted: '#888', quiet: '#666', accent: '#a855f7', danger: '#f00' }) }));
vi.mock('./useCustomMixEditor', () => ({
  useCustomMixEditor: ({ onSaved }: { onSaved: (mix: unknown, created: boolean) => void }) => {
    harness.savedHandler = onSaved;
    return {
      changed: true,
      saving: false,
      blocker: null,
      save: vi.fn(),
      applyTemplate: vi.fn(),
      draft: {
        name: 'Late Night',
        sources: [],
        trackCount: 25,
        order: 'shuffle',
        availability: 'library',
        schedule: { cadence: 'manual', timezone: 'UTC', hour: 9, weekdays: [], dayOfMonth: 1 },
        cooldownDays: 0,
        notPlayedDays: 0,
        perArtist: 0,
      },
      preview: { loading: false, tracks: [], error: null },
      canAddSource: true,
      failure: null,
      setName: vi.fn(),
      set: vi.fn(),
      addSource: vi.fn(),
    };
  },
  useSeedName: () => '',
  useSeedSearch: () => ({ results: [], isFetching: false }),
}));

describe('CustomMixForm preventRemove sync', () => {
  beforeEach(() => {
    harness.preventRemoveCallback = null;
    harness.alertButtons = [];
    harness.warn.mockReset();
    harness.savedHandler = null;
  });

  it('sets preventRemove to false when discarding changes so repeat() does not warn', () => {
    const repeat = vi.fn();
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={vi.fn()} />);
    act(() => {
      harness.preventRemoveCallback?.({ repeat });
    });
    const discard = harness.alertButtons.find(button => button.text === 'Discard Changes');
    expect(discard).toBeDefined();
    act(() => {
      discard?.onPress?.();
    });
    expect(repeat).toHaveBeenCalledTimes(1);
    expect(harness.warn).not.toHaveBeenCalled();
  });

  it('sets preventRemove to false when saving so disablePrevention() does not warn', () => {
    const onSaved = vi.fn();
    render(<CustomMixForm template="blank" onClose={vi.fn()} onSaved={onSaved} />);
    act(() => {
      harness.savedHandler?.({ id: 'm1' }, true);
    });
    expect(onSaved).toHaveBeenCalledWith({ id: 'm1' }, true);
    expect(harness.warn).not.toHaveBeenCalled();
  });
});
