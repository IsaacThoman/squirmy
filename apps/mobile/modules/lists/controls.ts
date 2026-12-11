import { requireNativeView } from 'expo';
import type { ComponentType } from 'react';
import type { ColorValue } from 'react-native';
import { Lists } from './index';

/*
 * The browse pages' controls as SwiftUI views of this module (`ios/BrowseControls.swift`), each
 * placed in an Expo UI `Host` as one view where Expo UI built a tree of them. iOS only: null
 * elsewhere.
 */

type NativeEvent<T> = { nativeEvent: T };

export type BrowseMenuOption = { value: string; label: string; icon?: string };
export type BrowseMenuSection = { title?: string; options: readonly BrowseMenuOption[] };

export type TitleMenuViewProps = {
  title: string;
  hint: string;
  size: number;
  /** Beside the iPad's tabs: one line whatever the title. */
  singleLine?: boolean;
  sections: readonly BrowseMenuSection[];
  value: string;
  textColor: ColorValue;
  /** The chevron after the title, in the secondary text colour. */
  chevronColor: ColorValue;
  onSelect: (event: NativeEvent<{ value: string }>) => void;
};

export type BrowseButtonViewProps = {
  label: string;
  icon?: string;
  title?: string;
  glass?: boolean;
  textColor: ColorValue;
  accentColor: ColorValue;
  onButtonPress: () => void;
};

export type SortMenuViewProps = {
  options: readonly BrowseMenuOption[];
  value: string;
  mutedColor: ColorValue;
  onSelect: (event: NativeEvent<{ value: string }>) => void;
};

export type SearchFieldViewProps = {
  placeholder: string;
  initialText: string;
  autoFocus?: boolean;
  /** Text JavaScript puts in the field, told apart from the last by `request`. */
  textRequest?: { request: number; text: string };
  focusRequest: number;
  blurRequest: number;
  /** A ✕ (Cancel before iOS 26) beside the field while it has the keyboard, which empties it and puts the keyboard away. */
  cancels?: boolean;
  surfaceColor: ColorValue;
  textColor: ColorValue;
  mutedColor: ColorValue;
  radius: number;
  onChangeText: (event: NativeEvent<{ text: string }>) => void;
  onFocusChange?: (event: NativeEvent<{ focused: boolean }>) => void;
};

export type GenreCardItem = {
  id: string;
  title: string;
  width: number;
  color: ColorValue;
  cover?: { uri: string; key?: string; thumbhash?: string };
  /** Offline: it fades, as unavailable collections do. */
  dim?: boolean;
};

export type GenreGridViewProps = {
  items: readonly GenreCardItem[];
  columns: number;
  quietColor: ColorValue;
  radius: number;
  onItemPress: (event: NativeEvent<{ id: string }>) => void;
};

const view = <P>(name: string): ComponentType<P> | null => Lists?.setSnapshot ? requireNativeView<P>('SquirmyLists', name) : null;

export const TitleMenuView = view<TitleMenuViewProps>('TitleMenuView');
export const BrowseButtonView = view<BrowseButtonViewProps>('BrowseButtonView');
export const SortMenuView = view<SortMenuViewProps>('SortMenuView');
export const SearchFieldView = view<SearchFieldViewProps>('SearchFieldView');
export const GenreGridView = view<GenreGridViewProps>('GenreGridView');
