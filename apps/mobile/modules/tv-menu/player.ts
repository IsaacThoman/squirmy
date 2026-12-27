import { requireNativeView } from 'expo';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';
import type { MenuAction } from './index';

export type PlayerItem = {
  id: 'info' | 'modes' | 'heart' | 'more' | 'liquid' | 'artwork' | 'guests' | 'device' | 'lyrics' | 'queue';
  label: string;
  icon?: string;
  active?: boolean;
  disabled?: boolean;
  failed?: boolean;
  actions?: MenuAction[];
};

export const PlayerButtons = requireNativeView<ViewProps & {
  items: PlayerItem[];
  timer?: string;
  onCommand: (event: NativeSyntheticEvent<{ id: PlayerItem['id']; action?: string }>) => void;
}>('SquirmyTVMenu', 'TVPlayerView');

export const PlayerTimeline = requireNativeView<ViewProps & {
  progress: number;
  elapsed: string;
  remaining: string;
  active: boolean;
  preview: boolean;
}>('SquirmyTVMenu', 'TVTimelineView');
