import {
  booleanOptions, decadeOptions, fieldInfo, fieldOptions, isDraftGroup, matchOptions, operatorOptions, sortOptions, sourceOptions, unitOptions, withField,
  type DraftCondition, type DraftGroup, type RuleOption,
} from '@squirmy/client-core';
import { PLAYLIST_NAME_MAX_LENGTH, type PlaylistDetail, type PlaylistSummary } from '@squirmy/contracts';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRatingsEnabled } from '../data/queries';
import {
  Button, ButtonGroup, Card, ConnectedButtonGroup, DropdownMenu, IconButton, MenuAnchor, SectionHeader, Switch, Text, TextField,
  gutter, haptics, shape, state, useM3Colors, withAlpha, type GroupOption,
} from '../material';
import { Icon } from '../ui';
import { SmartPlaylistHeader } from './SmartPlaylistChrome';
import { useSmartPlaylistEditor } from './smartPlaylist';

type ViewRef = ComponentRef<typeof View>;

/** Says "All rules" rather than the web's inline "all". */
const matchChoices: GroupOption<'all' | 'any'>[] = matchOptions.map(option => ({ key: option.value, label: option.value === 'all' ? 'All rules' : 'Any rule' }));

/** Called when a text field takes focus, so the form can scroll it clear of the keyboard. */
const RevealContext = createContext<(field: ViewRef | null) => void>(() => {});

/**
 * A smart playlist's name, description, rules and visibility, as a Material form in the sheet:
 * the iOS form's fields (`SmartPlaylistScreen.ios.tsx`) with the same editor (`useSmartPlaylistEditor`),
 * one card per rule or group, and Save in the header. `playlist` is the one being edited.
 */
export function SmartPlaylistForm({ playlist, onClose, onSaved }: {
  playlist?: PlaylistDetail; onClose: () => void; onSaved: (playlist: PlaylistSummary) => void;
}) {
  const colors = useM3Colors();
  const insets = useSafeAreaInsets();
  const editor = useSmartPlaylistEditor(playlist, onSaved);
  const ratings = useRatingsEnabled();
  const keyboard = useKeyboardReveal();
  const { draft } = editor;
  const problem = editor.failure
    ?? (editor.unfinished.size ? 'Finish the marked rules, or remove them.' : editor.badLimit ? 'The limit is a whole number of songs.' : null);
  const saveLabel = playlist ? 'Save' : 'Create';
  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
    <SmartPlaylistHeader title={playlist ? 'Edit smart playlist' : 'New smart playlist'} onClose={onClose}
      action={<Button label={editor.saving ? 'Saving…' : saveLabel} accessibilityLabel={editor.saving ? `${saveLabel}, saving` : saveLabel}
        disabled={!editor.name.trim() || editor.saving} onPress={() => void editor.save()} style={styles.save} />} />
    {/* Under the header, where it is seen whichever rule is on screen when Save is pressed. */}
    {problem ? <View style={[styles.problem, { backgroundColor: colors.errorContainer }]} accessibilityLiveRegion="polite">
      <Icon name="exclamationmark.circle" size={20} color={colors.onErrorContainer} />
      <Text variant="bodyMedium" color={colors.onErrorContainer} style={styles.flex}>{problem}</Text>
    </View> : null}
    <RevealContext.Provider value={keyboard.focus}>
      <ScrollView ref={keyboard.scroll} onScroll={keyboard.onScroll} scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 + keyboard.inset }]}>
        <View style={styles.section}>
          <Field label="Name" value={editor.name} onChange={editor.setName} maxLength={PLAYLIST_NAME_MAX_LENGTH} />
          <Field label="Description (optional)" value={editor.description} onChange={editor.setDescription} maxLength={2000} multiline
            supporting={playlist ? undefined : 'Its songs come from rules, and it keeps up as your music changes.'} />
        </View>

        <View style={styles.section}>
          <SectionHeader variant="list" title="Rules" style={styles.sectionHeader} />
          <DropdownField label="Songs from" value={draft.source} options={sourceOptions} onChange={source => editor.change({ source })} />
          <MatchChoice value={draft.match} onChange={match => editor.change({ match })} />
          <Text variant="bodyMedium" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
            {draft.rules.length ? editor.matchCount
              : `No rules: every song ${draft.source === 'library' ? 'in your library' : 'on this server'}. ${editor.matchCount}`}
          </Text>
        </View>

        {draft.rules.map((rule, index) => isDraftGroup(rule)
          ? <GroupCard key={rule.key} group={rule} number={index + 1} ratings={ratings} editor={editor} />
          : <RuleCard key={rule.key} title={`Rule ${index + 1}`} condition={rule} ratings={ratings} notch={colors.surfaceContainerHigh}
            unfinished={editor.unfinished.has(rule.key)} onChange={next => editor.changeCondition(null, rule.key, next)}
            style={{ backgroundColor: colors.surfaceContainerHigh }} />)}

        <ButtonGroup style={styles.wrap}>
          <Button variant="tonal" icon="plus" label="Add rule" disabled={!editor.canAdd} onPress={editor.addRule} />
          <Button variant="outlined" icon="plus.square.on.square" label="Add group" disabled={!editor.canAdd} onPress={editor.addGroup} />
        </ButtonGroup>

        <View style={styles.section}>
          <SectionHeader variant="list" title="Songs" style={styles.sectionHeader} />
          <DropdownField label="Order" value={draft.sort} options={sortOptions} onChange={sort => editor.change({ sort })} />
          <Field label="Limit (songs, optional)" value={draft.limit} onChange={limit => editor.change({ limit })} numeric
            error={editor.badLimit ? 'A whole number of songs' : null} />
        </View>

        <VisibilityRow value={editor.isPublic} onChange={editor.setPublic} />
      </ScrollView>
    </RevealContext.Provider>
  </View>;
}

type Editor = ReturnType<typeof useSmartPlaylistEditor>;

/** All or any, as Expressive's connected button group (it replaces segmented buttons) with its label above. */
function MatchChoice({ value, onChange }: { value: 'all' | 'any'; onChange: (value: 'all' | 'any') => void }) {
  const colors = useM3Colors();
  return <View style={styles.match}>
    <Text variant="labelLarge" color={colors.onSurfaceVariant}>Match</Text>
    <ConnectedButtonGroup fill accessibilityLabel="Match" options={matchChoices} value={value} onChange={onChange} />
  </View>;
}

/** A group: its own all-or-any, its rules on a deeper tone, and adding to it or removing it. */
function GroupCard({ group, number, ratings, editor }: { group: DraftGroup; number: number; ratings: boolean; editor: Editor }) {
  const colors = useM3Colors();
  return <Card style={{ backgroundColor: colors.surfaceContainerHigh }} contentStyle={styles.card}>
    <Text variant="titleMediumEmphasized" accessibilityRole="header">{`Rule ${number}: a group`}</Text>
    <MatchChoice value={group.match} onChange={match => editor.changeRule(group.key, () => ({ ...group, match }))} />
    {group.conditions.map((condition, index) => <RuleCard key={condition.key} title={`Rule ${number}.${index + 1}`} condition={condition}
      ratings={ratings} notch={colors.surfaceContainerHighest} unfinished={editor.unfinished.has(condition.key)}
      onChange={next => editor.changeCondition(group.key, condition.key, next)}
      style={{ backgroundColor: colors.surfaceContainerHighest, borderRadius: shape.large }} />)}
    <ButtonGroup style={styles.wrap}>
      <Button variant="tonal" icon="plus" label="Add rule to group" disabled={!editor.canAdd} onPress={() => editor.addToGroup(group.key)} />
      <Button variant="outlined" icon="trash" label="Remove group" onPress={() => editor.removeRule(group.key)} />
    </ButtonGroup>
  </Card>;
}

/**
 * One rule: its field, how it compares, the value (and the end of a range, or the unit of a
 * "in the last"), and Remove. A rule Save found unfinished is outlined in `error`.
 */
function RuleCard({ title, condition, ratings, unfinished, notch, onChange, style }: {
  title: string; condition: DraftCondition; ratings: boolean; unfinished: boolean; notch: string;
  onChange: (next: DraftCondition | null) => void; style: StyleProp<ViewStyle>;
}) {
  const colors = useM3Colors();
  const info = fieldInfo[condition.field];
  const operators = operatorOptions(condition.field);
  const set = (next: Partial<DraftCondition>) => onChange({ ...condition, ...next });
  const unit = info.unit ? ` (${info.unit})` : '';
  const dateCount = info.kind === 'date' && (condition.op === 'inLast' || condition.op === 'notInLast');
  return <Card style={[style, unfinished && { borderWidth: 2, borderColor: colors.error }]} contentStyle={styles.card}>
    <View style={styles.cardHeader}>
      <Text variant="titleSmall" color={colors.onSurfaceVariant} accessibilityRole="header" style={styles.flex}>{title}</Text>
      <IconButton icon="trash" accessibilityLabel={`Remove rule, ${info.label}`} onPress={() => onChange(null)} />
    </View>
    {/* What is compared and how, side by side as one line of the rule; the value under them. */}
    <View style={styles.pair}>
      <View style={styles.flex}>
        <DropdownField label="Field" value={condition.field} options={fieldOptions(ratings, condition.field)} notch={notch}
          onChange={field => onChange(withField(condition, field))} />
      </View>
      {operators.length > 0 && <View style={styles.flex}>
        <DropdownField label="Condition" value={condition.op} options={operators} notch={notch} onChange={op => set({ op })} />
      </View>}
    </View>
    {info.kind === 'decade' ? <DropdownField label="Decade" value={condition.value} options={decadeOptions} notch={notch} onChange={value => set({ value })} />
      : info.kind === 'boolean' ? <DropdownField label="Value" value={condition.value} options={booleanOptions} notch={notch} onChange={value => set({ value })} />
        : <Field label={info.kind === 'date' && !dateCount ? 'Date (YYYY-MM-DD)' : `Value${unit}`} value={condition.value} notch={notch}
          onChange={value => set({ value })} numeric={info.kind === 'number' || dateCount} />}
    {info.kind === 'number' && condition.op === 'between' && <Field label={`To${unit}`} value={condition.to} notch={notch}
      onChange={to => set({ to })} numeric />}
    {dateCount && <DropdownField label="Unit" value={condition.unit} options={unitOptions} notch={notch} onChange={value => set({ unit: value })} />}
    {unfinished && <View style={styles.unfinished}>
      <Icon name="exclamationmark.circle" size={18} color={colors.error} />
      <Text variant="labelLarge" color={colors.error}>Finish this rule</Text>
    </View>}
  </Card>;
}

/**
 * An exposed dropdown field: an outlined field showing the choice, its label in the border and
 * ▾ at the end, opening the choices as a menu the field's width (it scrolls when the list is
 * longer than the room on screen, as a rule's fields are).
 */
function DropdownField<T extends string>({ label, value, options, onChange, notch }: {
  label: string; value: T; options: readonly RuleOption<T>[]; onChange: (value: T) => void; notch?: string;
}) {
  const colors = useM3Colors();
  const anchor = useRef<ViewRef>(null);
  const [open, setOpen] = useState(false);
  const current = options.find(option => option.value === value)?.label ?? '';
  const accent = open ? colors.primary : colors.onSurfaceVariant;
  // The menu measures where the field is, so it opens once the keyboard (and the form's room
  // for it) has gone rather than over a field that is about to move.
  const show = () => {
    if (!Keyboard.isVisible()) return setOpen(true);
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      hidden.remove();
      requestAnimationFrame(() => setOpen(true));
    });
    Keyboard.dismiss();
  };
  return <>
    <MenuAnchor anchorRef={anchor}>
      <Pressable onPress={show}
        accessibilityRole="button" accessibilityLabel={`${label}, ${current}`} accessibilityHint="Shows the choices" accessibilityState={{ expanded: open }}
        android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }}
        style={[styles.dropdown, { borderColor: open ? colors.primary : colors.outline, borderWidth: open ? 2 : 1, paddingLeft: open ? 15 : 16 }]}>
        <Text variant="bodyLarge" numberOfLines={1} style={styles.flex}>{current}</Text>
        <Icon name="arrowtriangle.down.fill" size={24} color={accent} />
      </Pressable>
      <View pointerEvents="none" style={styles.dropdownLabelSlot}>
        <Text variant="bodySmall" color={accent} numberOfLines={1}
          style={[styles.dropdownLabel, { backgroundColor: notch ?? colors.surface }]}>{label}</Text>
      </View>
    </MenuAnchor>
    <DropdownMenu anchor={anchor} visible={open} onDismiss={() => setOpen(false)} matchAnchorWidth
      entries={options.map(option => ({ title: option.label, selected: option.value === value, onPress: () => onChange(option.value) }))} />
  </>;
}

/** A text field of the form, which scrolls itself clear of the keyboard when it takes focus. */
function Field({ label, value, onChange, maxLength, numeric, multiline, supporting, error, notch }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number; numeric?: boolean;
  /** Text that may run long (a description): it wraps, so it reads from its start. */
  multiline?: boolean;
  supporting?: string; error?: string | null; notch?: string;
}) {
  const colors = useM3Colors();
  const reveal = useContext(RevealContext);
  const box = useRef<ViewRef>(null);
  return <View ref={box} collapsable={false}>
    <TextField label={label} value={value} onChangeText={onChange} maxLength={maxLength} supportingText={error ?? supporting} error={Boolean(error)}
      background={notch ?? colors.surface}
      multiline={multiline} keyboardType={numeric ? 'decimal-pad' : 'default'} returnKeyType={multiline ? 'default' : 'done'} onFocus={() => reveal(box.current)} />
  </View>;
}

/** Visible to everyone: a switch row whose title may wrap at large text sizes rather than cut off. */
function VisibilityRow({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  const colors = useM3Colors();
  const label = 'Visible to everyone on this server';
  return <View style={[styles.visibility, { backgroundColor: colors.surfaceContainer }]}>
    <Pressable accessible={false} onPress={() => {
      (value ? haptics.toggleOff : haptics.toggleOn)();
      onChange(!value);
    }} android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }} style={styles.visibilityRow}>
      <View style={styles.flex}>
        <Text variant="bodyLarge">{label}</Text>
        <Text variant="bodyMedium" color={colors.onSurfaceVariant}>Other members see the songs your rules find for you.</Text>
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} />
    </Pressable>
  </View>;
}

/**
 * Keeps the focused field above the keyboard. The sheet rises with the keyboard only as far as
 * the screen allows, so at 92% height most of the keyboard still covers its bottom: the form
 * pads its end by the covered part (so the last fields can scroll clear) and scrolls the focused
 * field into the space left. Android's ScrollView has no `automaticallyAdjustKeyboardInsets`.
 */
function useKeyboardReveal() {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  const focused = useRef<ViewRef | null>(null);
  const keyboardTop = useRef<number | null>(null);
  const [keyboard, setKeyboard] = useState({ inset: 0, shown: 0 });

  const reveal = useCallback(() => {
    const field = focused.current;
    const view = scroll.current;
    const top = keyboardTop.current;
    if (!field || !view || top === null) return;
    view.measureInWindow((_x, viewY, _width, viewHeight) => field.measureInWindow((_fx, fieldY, _fw, fieldHeight) => {
      const visibleTop = viewY + 8;
      const visibleBottom = Math.min(viewY + viewHeight, top) - 16;
      let delta = fieldY + fieldHeight > visibleBottom ? fieldY + fieldHeight - visibleBottom : 0;
      if (fieldY - delta < visibleTop) delta = fieldY - visibleTop;
      if (delta) view.scrollTo({ y: Math.max(0, offset.current + delta), animated: true });
    }));
  }, []);

  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', event => {
      keyboardTop.current = event.endCoordinates.screenY;
      const measure = scroll.current;
      if (!measure) return;
      measure.measureInWindow((_x, y, _width, height) => setKeyboard(current => ({
        inset: Math.max(0, Math.min(event.endCoordinates.height, y + height - event.endCoordinates.screenY)),
        shown: current.shown + 1,
      })));
    });
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
      setKeyboard(current => ({ ...current, inset: 0 }));
    });
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  // Once the padding for the keyboard is laid out, so the scroll is not cut short.
  useEffect(() => {
    if (!keyboard.shown) return;
    const timer = setTimeout(reveal, 32);
    return () => clearTimeout(timer);
  }, [keyboard, reveal]);

  return {
    scroll,
    inset: keyboard.inset,
    focus: useCallback((field: ViewRef | null) => {
      focused.current = field;
      reveal();
    }, [reveal]),
    onScroll: useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
      offset.current = event.nativeEvent.contentOffset.y;
    }, []),
  };
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  flex: { flex: 1 },
  problem: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: gutter, marginBottom: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: shape.medium },
  content: { paddingHorizontal: gutter, paddingTop: 8, gap: 24 },
  section: { gap: 16 },
  sectionHeader: { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 },
  match: { gap: 8 },
  card: { padding: 16, gap: 12 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', marginTop: -8, marginRight: -8, marginBottom: -6 },
  pair: { flexDirection: 'row', gap: 8 },
  save: { alignSelf: 'center' },
  unfinished: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrap: { flexWrap: 'wrap', rowGap: 8 },
  dropdown: { minHeight: 56, borderRadius: shape.extraSmall, flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 8, overflow: 'hidden' },
  dropdownLabelSlot: { position: 'absolute', left: 12, right: 12, top: -8, flexDirection: 'row' },
  dropdownLabel: { paddingHorizontal: 4 },
  visibility: { borderRadius: shape.large, overflow: 'hidden' },
  visibilityRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 16, paddingRight: 24, paddingVertical: 12, minHeight: 72 },
});
