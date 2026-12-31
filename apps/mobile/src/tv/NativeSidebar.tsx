import { Host, RNHostView, TabView } from '@expo/ui/swift-ui';
import { tabViewStyle } from '@expo/ui/swift-ui/modifiers';
import { requireNativeView } from 'expo';
import { createStandardRouterNavigator, TabRouter, type NavigatorContentProps } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import { sidebarTabs, useCurrentSidebarTab, useSidebarChrome } from './Sidebar';
import type { Category, CategoryId } from './screens/libraryCategories';

const TabPage = requireNativeView<{ hideSidebar: boolean; interceptExit: boolean; onExit?: () => void; children: ReactNode }>('SquirmyTVMenu', 'TVTabPage');
const TabFocus = requireNativeView<ViewProps & {
  onFocusWithinChange: (event: NativeSyntheticEvent<{ inside: boolean }>) => void;
}>('SquirmyTVMenu', 'TVTabFocusView');
const LibraryList = requireNativeView<{
  categories: Category[];
  genres: Category[];
  selected: CategoryId;
  suspended: boolean;
  onSelect: (event: NativeSyntheticEvent<{ id: CategoryId }>) => void;
}>('SquirmyTVMenu', 'TVLibraryList');

/** Expo Router owns selection and each stack. SwiftUI owns the sidebar and its focus transitions. */
function SidebarContent({ state, descriptors, actions }: NavigatorContentProps<object>) {
  const chrome = useSidebarChrome();
  const { atRoot } = useCurrentSidebarTab();
  const selected = state.routes[state.index]!;
  return <Host style={styles.fill} colorScheme="dark" ignoreSafeArea="all">
    <TabView selection={selected.name} onSelectionChange={name => actions.navigate(name)}
      modifiers={[tabViewStyle({ type: 'sidebarAdaptable' })]}>
      {sidebarTabs.map(item => {
        // Expo Router creates a route on the first visit. Keep the native tab stable before then.
        const route = state.routes.find(candidate => candidate.name === item.route);
        const active = item.route === selected.name;
        return <TabView.Tab key={item.route} value={item.route} label={item.label} systemImage={item.icon}>
          <TabPage hideSidebar={active && (!atRoot || !!chrome?.hidden)}
            interceptExit={active && !!chrome?.onExit} onExit={chrome?.onExit}>
            <RNHostView>
              <TabFocus style={styles.fill} onFocusWithinChange={({ nativeEvent }) => {
                if (active && atRoot) chrome?.setOpen(!nativeEvent.inside);
              }}>
                {route && descriptors[route.key]?.render()}
              </TabFocus>
            </RNHostView>
          </TabPage>
        </TabView.Tab>;
      })}
    </TabView>
  </Host>;
}

export const NativeTabs = createStandardRouterNavigator(SidebarContent, TabRouter);

export function LibrarySidebar({ categories, genres, selected, onSelect }: {
  categories: Category[]; genres: Category[]; selected: CategoryId; onSelect: (id: CategoryId) => void;
}) {
  const chrome = useSidebarChrome();
  return <Host style={styles.library} colorScheme="dark">
    <LibraryList categories={categories} genres={genres} selected={selected} suspended={!!chrome?.isOpen}
      onSelect={({ nativeEvent }) => onSelect(nativeEvent.id)} />
  </Host>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // The plain tvOS list supplies its own leading inset and room for the focus effect.
  library: { position: 'absolute', left: -26, top: 145, bottom: 0, width: 430 },
});
