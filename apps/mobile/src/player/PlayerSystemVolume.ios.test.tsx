// @vitest-environment jsdom
import { useLayoutEffect, useRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '../../test/render';
import { PlayerSystemVolume } from './PlayerSystemVolume.ios';
import { usePlayerSettled } from './visibility';

const phone = vi.hoisted(() => {
  const shared = <T,>(value: T) => ({ value, get() { return this.value; } });
  return {
    physical: true, volume: 0.25,
    motion: { active: shared(true), expanding: shared(true), dragging: shared(false), lead: shared(0), follow: shared(0) },
    listeners: new Map<string, () => void>(),
  };
});

vi.mock('expo-device', () => ({ get isDevice() { return phone.physical; } }));
vi.mock('../theme', () => ({ useColors: () => ({ accent: 'white', sliderTrack: 'gray' }) }));
vi.mock('./transition', () => ({ usePlayerTransition: () => ({ motion: phone.motion }) }));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (set: (v: boolean) => void, value: boolean) => set(value) }));
vi.mock('react-native-reanimated', () => ({
  useAnimatedReaction(read: () => boolean | null, react: (now: boolean | null, before: boolean | null) => void) {
    const before = useRef<boolean | null>(null);
    useLayoutEffect(() => {
      const now = read();
      react(now, before.current);
      before.current = now;
    });
  },
}));
vi.mock('../../modules/now-playing', () => {
  const addListener = (name: string, notify: () => void) => {
    phone.listeners.set(name, notify);
    return { remove: () => phone.listeners.delete(name) };
  };
  return {
    default: { addListener },
    SystemVolume: { getVolume: () => phone.volume, addListener },
    SystemVolumeSlider: ({ onScreen }: { onScreen: boolean }) => onScreen ? <div role="slider" /> : null,
    SliderBar: ({ value }: { value: number }) => <div data-testid="track">{value}</div>,
  };
});

function Player() {
  const settled = usePlayerSettled();
  return <><PlayerSystemVolume />{settled && <div>Settled</div>}</>;
}

describe('iPhone system volume during player transitions', () => {
  const { active, expanding, dragging, lead, follow } = phone.motion;
  beforeEach(() => {
    phone.physical = active.value = expanding.value = true;
    dragging.value = false;
    lead.value = follow.value = 0;
    phone.volume = 0.25;
  });

  it('draws the actual level before the springs settle, then retains the system control until fully closed', () => {
    const { rerender } = render(<Player />);
    expect(screen.getByTestId('track').textContent).toBe('0.25');
    phone.volume = 0.75;
    act(() => phone.listeners.get('onRouteChange')?.());
    expect(screen.getByTestId('track').textContent).toBe('0.75');
    lead.value = 1;
    follow.value = 0.99;
    rerender(<Player />);
    expect(screen.queryByText('Settled')).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByTestId('track')).toBeTruthy();

    follow.value = 1;
    rerender(<Player />);
    const slider = screen.getByRole('slider');
    expect(screen.queryByTestId('track')).toBeNull();
    expect(phone.listeners.size).toBe(0);
    dragging.value = true;
    rerender(<Player />);
    expect(screen.queryByText('Settled')).toBeNull();
    expect(screen.getByRole('slider')).toBe(slider);
    dragging.value = false;
    rerender(<Player />);
    expect(screen.getByText('Settled')).toBeTruthy();
    expect(screen.getByRole('slider')).toBe(slider);

    expanding.value = false;
    lead.value = 0.5;
    rerender(<Player />);
    expect(screen.getByRole('slider')).toBe(slider);
    active.value = false;
    rerender(<Player />);
    expect(screen.queryByRole('slider')).toBeNull();
    phone.volume = 0;
    act(() => phone.listeners.get('onVolumeChange')?.());
    expect(screen.getByTestId('track').textContent).toBe('0');
  });

  it('keeps the read-only track on Simulator, where the system slider is empty', () => {
    phone.physical = false;
    lead.value = follow.value = 1;
    render(<Player />);
    expect(screen.getByTestId('track')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
  });
});
