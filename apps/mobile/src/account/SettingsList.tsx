import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View, type ScrollView, type StyleProp, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AppBarTitle, Button, ChoiceDialog, ListGroup, ListItem, LoadingIndicator, MaterialShape, SectionHeader, Switch, Text, TopAppBar, gutter, haptics,
  useAppBarScroll, useKeyboardInset, useM3Colors, type ChoiceOption, type ListItemProps,
} from '../material';
import { sentenceCase } from '../dialogButtons';
import { displayFontScale } from '../fontScale';
import { Icon } from '../ui';

/**
 * Android's settings vocabulary, shared by Settings, Downloads, Your Uploads and Storage: a
 * full-screen page under a large top app bar, sections of grouped list items, switches for
 * booleans and a radio dialog for a choice, as Android's own settings and Google's apps have them.
 * Labels and small print are put in sentence case (`sentenceCase`): the shared strings are
 * written in Apple's title case for iOS.
 */

/** A full-screen settings page: the large title collapsing into the bar as it scrolls, Back at the start. */
export function SettingsPage({ title, onBack, children, footer }: {
  title: string; onBack: () => void; children: ReactNode;
  /** Pinned under the content, such as a page's one action. */
  footer?: ReactNode;
}) {
  const colors = useM3Colors();
  const { bottom } = useSafeAreaInsets();
  const { scrollY, onScroll } = useAppBarScroll();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboard = useKeyboardInset(scroll);
  return <View style={[styles.page, { backgroundColor: colors.surface, paddingBottom: keyboard }]}>
    <Animated.ScrollView ref={scroll} onScroll={onScroll} scrollEventThrottle={16} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={{ paddingBottom: bottom + 24 }}>
      <AppBarTitle title={title} />
      {children}
    </Animated.ScrollView>
    {footer}
    <TopAppBar title={title} variant="large" scrollY={scrollY} navigation={{ accessibilityLabel: 'Back', onPress: onBack }} />
  </View>;
}

/** A section: its heading in `primary`, the items as one segmented group, and small print under it. */
export function SettingsSection({ title, footer, error, children, style }: {
  title?: string;
  /** What the section's settings do, under the group. */
  footer?: string | null;
  /** What the last change here was refused with, in `error` (the app has no toasts). */
  error?: string | null;
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return <View style={[styles.section, style]}>
    {title ? <SectionHeader variant="list" title={title} /> : <View style={styles.untitled} />}
    {children ? <ListGroup style={styles.group}>{children}</ListGroup> : null}
    {error ? <Note error>{error}</Note> : null}
    {footer ? <Note>{sentenceCase(footer)}</Note> : null}
  </View>;
}

/** Small print under a group, or a refusal in `error`. */
export function Note({ children, error = false }: { children: string; error?: boolean }) {
  const colors = useM3Colors();
  return <Text variant={error ? 'bodyMediumEmphasized' : 'bodyMedium'} color={error ? colors.error : colors.onSurfaceVariant}
    accessibilityLiveRegion={error ? 'polite' : 'none'} style={styles.note}>{children}</Text>;
}

type Segment = Pick<ListItemProps, 'segment'>;

/**
 * A setting with a few values: its name, the current value under it, and a radio dialog to
 * change it. `note` goes at the top of the dialog, saying what the setting does. `stops`: an
 * ordered scale (a length of time), chosen on a slider with a stop at each value.
 */
export function ChoiceItem<T extends string | number>({ headline: label, options, value, onChange, note, disabled, segment, stops }: {
  headline: string;
  options: readonly ChoiceOption<T>[];
  value: T;
  onChange: (value: T) => void;
  note?: string;
  disabled?: boolean;
  stops?: boolean;
} & Segment) {
  const [open, setOpen] = useState(false);
  const headline = sentenceCase(label);
  const current = sentenceCase(options.find(option => option.value === value)?.label ?? '');
  return <>
    <ListItem headline={headline} headlineLines={0} supporting={current} segment={segment} disabled={disabled}
      accessibilityLabel={`${headline}, ${current}`} accessibilityHint="Opens the choices" onPress={() => setOpen(true)} />
    <ChoiceDialog visible={open} title={headline} text={note} options={options} value={value} onChange={onChange} onDismiss={() => setOpen(false)} stops={stops} />
  </>;
}

/** A row that opens a subpage of Settings: its icon, name and current summary under it. */
export function NavigationItem({ headline: label, supporting, preserveSupportingCase = false, icon, onPress, segment, accessibilityLabel }: {
  headline: string;
  supporting?: string | null;
  /** Keep user-authored names (such as EQ profiles) exactly as written. */
  preserveSupportingCase?: boolean;
  icon?: string;
  onPress: () => void;
  accessibilityLabel?: string;
} & Segment) {
  const colors = useM3Colors();
  const headline = sentenceCase(label);
  const detail = supporting ? (preserveSupportingCase ? supporting : sentenceCase(supporting)) : undefined;
  return <ListItem headline={headline} headlineLines={0} supporting={detail} supportingLines={0} segment={segment}
    accessibilityLabel={accessibilityLabel ?? (detail ? `${headline}, ${detail}` : headline)}
    leading={icon ? { icon, color: colors.onSurfaceVariant } : undefined} onPress={onPress} />;
}

/** An inline selectable choice row on a dedicated settings page, announced as a radio option. */
export function RadioItem({ headline: label, supporting, selected, onPress, segment }: {
  headline: string;
  supporting?: string | null;
  selected: boolean;
  onPress: () => void;
} & Segment) {
  const colors = useM3Colors();
  const headline = sentenceCase(label);
  const detail = supporting ? sentenceCase(supporting) : undefined;
  return <ListItem headline={headline} headlineLines={0} supporting={detail} supportingLines={0} segment={segment}
    selected={selected} accessibilityRole="radio"
    accessibilityLabel={detail ? `${headline}, ${detail}` : headline}
    trailing={selected ? <Icon name="checkmark" size={22} color={colors.onSecondaryContainer} /> : undefined}
    onPress={() => {
      if (!selected) haptics.segmentTick();
      onPress();
    }} />;
}

/** An on/off setting: exposed as one logical switch to TalkBack, toggled from anywhere on the row. */
export function SwitchItem({ headline: label, supporting, icon, value, onChange, disabled, segment }: {
  headline: string;
  supporting?: string | null;
  icon?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
} & Segment) {
  const colors = useM3Colors();
  const headline = sentenceCase(label);
  const detail = supporting ? sentenceCase(supporting) : undefined;
  const toggle = () => {
    if (disabled) return;
    const next = !value;
    (next ? haptics.toggleOn : haptics.toggleOff)();
    onChange(next);
  };
  return <ListItem headline={headline} headlineLines={0} supporting={detail} supportingLines={0} segment={segment} disabled={disabled}
    leading={icon ? { icon, color: colors.onSurfaceVariant } : undefined}
    accessibilityRole="switch" checked={value}
    accessibilityLabel={detail ? `${headline}, ${detail}` : headline}
    trailing={<View importantForAccessibility="no-hide-descendants" pointerEvents="none">
      <Switch value={value} disabled={disabled} onValueChange={onChange} />
    </View>}
    onPress={disabled ? undefined : toggle} />;
}

/** A label and its value, read only (what is used, who is signed in). */
export function ValueItem({ headline, value, segment }: { headline: string; value: string } & Segment) {
  const colors = useM3Colors();
  return <ListItem headline={headline} headlineLines={0} segment={segment} accessibilityLabel={`${headline}, ${value}`}
    trailing={<Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.value}>{value}</Text>} />;
}

/** An action: plain, or in `error` for one that deletes or ends something. */
export function ActionItem({ headline, supporting, icon, destructive = false, disabled, onPress, segment, accessibilityLabel }: {
  headline: string;
  supporting?: string | null;
  icon?: string;
  destructive?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
} & Segment) {
  const colors = useM3Colors();
  return <ListItem headline={headline} headlineLines={0} supporting={supporting} supportingLines={0} segment={segment} disabled={disabled}
    headlineColor={destructive ? colors.error : undefined} accessibilityLabel={accessibilityLabel}
    leading={icon ? { icon, color: destructive ? colors.error : colors.onSurfaceVariant } : undefined} onPress={onPress} />;
}

/**
 * A page or section with nothing in it yet (Your uploads, Downloads): its icon on an Expressive
 * cookie in `secondaryContainer`, a headline, what would fill it and how, and an optional way
 * there as an outlined button. `fill` centres it in the room under the page's title, for a page
 * that is only this.
 */
export function SettingsEmpty({ icon, title, description, action, fill = false }: {
  icon: string; title: string; description: string; action?: { label: string; icon?: string; onPress: () => void }; fill?: boolean;
}) {
  const colors = useM3Colors();
  const { height } = useWindowDimensions();
  return <View style={[styles.empty, fill && { minHeight: height * 0.55 }]}>
    <MaterialShape name="Cookie9Sided" size={112} color={colors.secondaryContainer} style={styles.emptyMark}>
      <Icon name={icon} size={44} color={colors.onSecondaryContainer} />
    </MaterialShape>
    <Text variant="headlineSmallEmphasized" accessibilityRole="header" maxFontSizeMultiplier={displayFontScale} style={styles.center}>{title}</Text>
    <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.center}>{description}</Text>
    {action && <Button variant="outlined" label={action.label} icon={action.icon} onPress={action.onPress} style={styles.emptyAction} />}
  </View>;
}

/** A section that is still loading: Expressive's loading indicator in its place. */
export function SectionLoading({ label }: { label: string }) {
  return <View style={styles.loading}><LoadingIndicator accessibilityLabel={label} /></View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  section: { paddingBottom: 8 },
  untitled: { height: 8 },
  group: { marginHorizontal: gutter },
  note: { paddingHorizontal: gutter + 16, paddingTop: 8 },
  value: { maxWidth: '55%', textAlign: 'right' },
  loading: { alignItems: 'center', paddingVertical: 24 },
  empty: { alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: gutter * 2, paddingVertical: 24 },
  emptyMark: { marginBottom: 12 },
  center: { textAlign: 'center' },
  emptyAction: { marginTop: 16, alignSelf: 'center' },
});
