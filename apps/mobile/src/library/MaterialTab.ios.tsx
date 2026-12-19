import type { ReactNode, Ref } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import type { SearchHandle } from './BrowseControls';
import { gutter } from './gridLayout';
import type * as Material from './MaterialTab';
import type { TabAction } from './MaterialTab';

/*
 * iOS (and tvOS) draw their own title rows (Library.tsx), so Android's Material tab chrome
 * (`MaterialTab.tsx`) is nothing here.
 */

export type { ChipGroup, TabAction } from './MaterialTab';

export const materialTabs = false;

export function MaterialLoadingIndicator(_props: { accessibilityLabel?: string }) {
  return null;
}

export const tabGutter = gutter;

export function useTabScroll(): SharedValue<number> | undefined {
  return undefined;
}

export function TabAppBar(_props: {
  title: string; scrollY: SharedValue<number> | undefined; actions?: readonly TabAction[]; account?: () => void; onBack?: () => void; onLocalBack?: () => void;
}) {
  return null;
}

export function OfflineMark(_props: { color?: string; style?: StyleProp<ViewStyle> } = {}) {
  return null;
}

export function TabSection(_props: { title: string; actionLabel?: string; onAction?: () => void }) {
  return null;
}

export function TabTitle(_props: { title: string; inline?: boolean; endRoom?: number }) {
  return null;
}

export function tabBarEnd(_actions: number, _account: boolean): number {
  return 0;
}

export const FilterChips: typeof Material.FilterChips = () => null;

export const ScopeChip: typeof Material.ScopeChip = () => null;

export function SearchViewHeader(_props: {
  title: string; value: string; onChangeText: (text: string) => void; placeholder: string; active: boolean;
  onActiveChange: (active: boolean) => void; scrollY: SharedValue<number> | undefined; inputRef?: Ref<SearchHandle>;
  busy?: boolean; children?: ReactNode;
}) {
  return null;
}
