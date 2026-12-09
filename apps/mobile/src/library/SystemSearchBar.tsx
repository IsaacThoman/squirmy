import { Stack } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, type PropsWithChildren, type Ref } from 'react';
import { View } from 'react-native';
import type { SearchBarCommands } from 'react-native-screens';
import type { SearchHandle } from './BrowseControls';
import { searchPlaceholders } from './search';
import { tapFeedback } from './shared';

/**
 * Search's navigation bar as the tab's stack sets it before the page draws: the large title and
 * an empty search field, so the first switch to Search shows them at once rather than a blank
 * page while its screen draws for the first time (`BrowseStack` draws a tab's screen when it is
 * first shown). `SystemSearchBar` takes the bar over once it draws.
 */
export function searchHeaderOptions(color: string) {
  return {
    headerShown: true, title: 'Search', headerLargeTitle: true, headerShadowVisible: false, headerTintColor: color,
    headerSearchBarOptions: {
      placeholder: searchPlaceholders.all, placement: 'stacked', hideWhenScrolling: false, hideNavigationBar: false,
      obscureBackground: false, autoCapitalize: 'none', tintColor: color,
    },
  } as const;
}

export type SearchScope<T extends string> = { title?: string; options: readonly T[] };

/**
 * Search's title and field on iOS: the navigation bar's large title and the system search bar
 * under it (`UISearchController`, through the native stack's header), so the field is the
 * system's own glass field, with its Cancel button, Dynamic Type and keyboard, and sits where
 * the search tab (`role="search"`) expects it. What Search looks in is a menu on the bar's
 * filter button, as Mail and Files filter, since seven choices are too many for a scope bar on
 * a phone: the button shows selected while a choice other than everything narrows the results.
 */
export function SystemSearchBar<T extends string>({ placeholder, onChangeText, onFocusChange, inputRef, scopes, scope, all, label, onScope, color, accent }: {
  placeholder: string;
  onChangeText: (text: string) => void;
  /** The field took or lost the keyboard. */
  onFocusChange?: (focused: boolean) => void;
  inputRef?: Ref<SearchHandle>;
  scopes: readonly SearchScope<T>[];
  scope: T;
  all: T;
  label: (scope: T) => string;
  onScope: (scope: T) => void;
  /** The text colour: the bar's buttons and the field's cursor stay monochrome. */
  color: string;
  /** The filter button's tint while a choice narrows the results: the accent marks a selection. */
  accent: string;
}) {
  const bar = useRef<SearchBarCommands>(null);
  useImperativeHandle(inputRef, () => ({
    focus: () => bar.current?.focus(),
    blur: () => bar.current?.blur(),
    setText: (text: string) => bar.current?.setText(text),
  }), []);
  // The same options and handlers while the colour holds: new ones set the bar again on every keystroke.
  const options = useMemo(() => ({ headerShown: true, title: 'Search', headerLargeTitle: true, headerShadowVisible: false, headerTintColor: color }), [color]);
  const handlers = useRef({ onChangeText, onFocusChange });
  useLayoutEffect(() => {
    handlers.current = { onChangeText, onFocusChange };
  });
  const changeText = useCallback((event: { nativeEvent: { text: string } }) => handlers.current.onChangeText(event.nativeEvent.text), []);
  const cancel = useCallback(() => handlers.current.onChangeText(''), []);
  const focus = useCallback(() => handlers.current.onFocusChange?.(true), []);
  const blur = useCallback(() => handlers.current.onFocusChange?.(false), []);
  const choose = (next: T) => {
    tapFeedback();
    onScope(next);
  };
  return <>
    <Stack.Screen options={options} />
    <Stack.SearchBar ref={bar} placeholder={placeholder} placement="stacked" hideWhenScrolling={false} hideNavigationBar={false} obscureBackground={false}
      autoCapitalize="none" tintColor={color} onChangeText={changeText} onCancelButtonPress={cancel} onFocus={focus} onBlur={blur} />
    <Stack.Toolbar placement="right">
      {/* Narrowed, the button is selected (the prominent, tinted glass), not a filled circle inside the glass one. */}
      <Stack.Toolbar.Menu icon="line.3.horizontal.decrease" variant={scope === all ? 'plain' : 'prominent'} tintColor={scope === all ? undefined : accent}
        accessibilityLabel={`Search in ${label(scope)}`} accessibilityHint="Chooses what Search finds">
        {scopes.map((group, index) => <Stack.Toolbar.Menu key={index} inline title={group.title}>
          {group.options.map(option => <Stack.Toolbar.MenuAction key={option} isOn={option === scope} onPress={() => choose(option)}>
            {label(option)}
          </Stack.Toolbar.MenuAction>)}
        </Stack.Toolbar.Menu>)}
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  </>;
}

/**
 * Search's page under its bar. The native stack lays a page out under the navigation bar from
 * iOS 26 on; with a large title it leaves the room to a scroll view that UIKit tracks, which the
 * native results list is not, so the page starts under the bar itself. As the bar shrinks (a
 * focused field hides the large title) the page follows it.
 */
export function UnderSearchBar({ children }: PropsWithChildren) {
  const top = useHeaderHeight();
  return <View style={{ flex: 1, paddingTop: top }}>{children}</View>;
}
