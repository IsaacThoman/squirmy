import {
  booleanOptions, decadeOptions, fieldInfo, fieldOptions, isDraftGroup, matchOptions, operatorOptions, sortOptions, sourceOptions, unitOptions, withField,
  type DraftCondition, type DraftGroup, type RuleOption,
} from '@squirmy/client-core';
import { PLAYLIST_NAME_MAX_LENGTH, type PlaylistDetail, type PlaylistSummary } from '@squirmy/contracts';
import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRatingsEnabled } from '../data/queries';
import {
  Button, ButtonGroup, Card, ConnectedButtonGroup, DropdownMenu, MenuAnchor, SectionHeader, Switch, Text, TextField,
  gutter, haptics, shape, state, useM3Colors, withAlpha, type GroupOption,
} from '../material';
import { Icon } from '../ui';
import { SmartPlaylistHeader } from './SmartPlaylistChrome';
import { showAlert } from '../dialog';
import { SystemBack } from '../systemBack';
import { useSmartPlaylistEditor } from './smartPlaylist';
import { conditionHints, saveBlocker, type FieldHint } from './smartPlaylistText';

type ViewRef = ComponentRef<typeof View>;

/** Says "All rules" rather than the web's inline "all". */
const matchChoices: GroupOption<'all' | 'any'>[] = matchOptions.map(option => ({ key: option.value, label: option.value === 'all' ? 'All rules' : 'Any rule' }));

/** Called when a text field takes focus, so the form can scroll it clear of the keyboard. */
const RevealContext = createContext<(field: ViewRef | null) => void>(() => {});

/**
 * A smart playlist's name, description, rules and visibility, as a Material full-screen dialog:
 * the iOS form's fields (`SmartPlaylistScreen.ios.tsx`) with the same editor (`useSmartPlaylistEditor`),
 * as filled fields. Rules are plain blocks on the page, one after another, and a group is the
 * page's one card (outlined) around its own: never a box in a box beyond the fields themselves.
 * What the rules find (songs and length) is pinned at the foot with Save, which waits until
 * every rule is finished; an unfinished rule says what it needs at its field.
 */
export function SmartPlaylistForm({ playlist, onClose, onSaved }: {
  playlist?: PlaylistDetail; onClose: () => void; onSaved: (playlist: PlaylistSummary) => void;
}) {
  const colors = useM3Colors();
  const editor = useSmartPlaylistEditor(playlist, onSaved);
  const ratings = useRatingsEnabled();
  const keyboard = useKeyboardReveal();
  const { draft } = editor;
  const blocker = saveBlocker(draft, { name: editor.name, incomplete: editor.incomplete, badLimit: editor.limitInvalid });
  // What the form held when it opened, so ✕ and back ask before throwing away changes (a
  // full-screen dialog's close discards, as Material has it, but never silently).
  const fields = JSON.stringify([editor.name, editor.description, editor.isPublic, draft]);
  const [opened] = useState(fields);
  const close = () => {
    if (fields === opened || editor.saving) return onClose();
    Keyboard.dismiss();
    showAlert(playlist ? 'Discard changes?' : 'Discard smart playlist?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: onClose },
    ]);
  };
  return <View style={[styles.page, { backgroundColor: colors.surface }]}>
    <SystemBack enabled={fields !== opened && !editor.saving} onBack={close} />
    <SmartPlaylistHeader title={playlist ? 'Edit smart playlist' : 'New smart playlist'} onClose={close} />
    {/* Under the header, where it is seen whichever rule is on screen: what the server refused. */}
    {editor.failure ? <View style={[styles.problem, { backgroundColor: colors.errorContainer }]} accessibilityLiveRegion="polite">
      <Icon name="exclamationmark.circle" size={20} color={colors.onErrorContainer} />
      <Text variant="bodyMedium" color={colors.onErrorContainer} style={styles.flex}>{editor.failure}</Text>
    </View> : null}
    <RevealContext.Provider value={keyboard.focus}>
      <ScrollView ref={keyboard.scroll} onScroll={keyboard.onScroll} scrollEventThrottle={32}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={styles.flex}
        contentContainerStyle={[styles.content, { paddingBottom: 32 + keyboard.inset }]}>
        <View style={styles.section}>
          <Field label="Name" value={editor.name} onChange={editor.setName} maxLength={PLAYLIST_NAME_MAX_LENGTH} />
          <Field label="Description (optional)" value={editor.description} onChange={editor.setDescription} maxLength={2000} multiline
            supporting={playlist ? undefined : 'Its songs come from rules, and it keeps up as your music changes.'} />
        </View>

        <View style={styles.section}>
          <SectionHeader variant="list" title="Rules" style={styles.sectionHeader} />
          <DropdownField label="Songs from" value={draft.source} options={sourceOptions} onChange={source => editor.change({ source })} />
          <MatchChoice value={draft.match} onChange={match => editor.change({ match })} />
          {!draft.rules.length && <Text variant="bodyMedium" color={colors.onSurfaceVariant}>
            {`No rules: every song ${draft.source === 'library' ? 'in your library' : 'on this server'}.`}
          </Text>}
        </View>

        <View>
          {draft.rules.map((rule, index) => <Fragment key={rule.key}>
            {index > 0 && <RuleDivider />}
            {isDraftGroup(rule)
              ? <GroupCard group={rule} number={index + 1} ratings={ratings} editor={editor} />
              : <RuleBlock title={`Rule ${index + 1}`} condition={rule} ratings={ratings} incomplete={editor.incomplete.has(rule.key)}
                onChange={next => editor.changeCondition(null, rule.key, next)} />}
          </Fragment>)}
        </View>

        <ButtonGroup style={styles.wrap}>
          <Button variant="tonal" icon="plus" label="Add rule" disabled={!editor.canAdd} onPress={editor.addRule} />
          <Button variant="outlined" icon="plus.square.on.square" label="Add group" disabled={!editor.canAdd} onPress={editor.addGroup} />
        </ButtonGroup>

        <View style={styles.section}>
          <SectionHeader variant="list" title="Songs" style={styles.sectionHeader} />
          <DropdownField label="Order" value={draft.sort} options={sortOptions} onChange={sort => editor.change({ sort })} />
          <Field label="Limit (songs, optional)" value={draft.limit} onChange={limit => editor.change({ limit })} numeric
            error={editor.limitInvalid ? 'A whole number of songs' : null} />
        </View>

        <VisibilityRow value={editor.isPublic} onChange={editor.setPublic} />
      </ScrollView>
    </RevealContext.Provider>
    {/* Until the rules can be read there is nothing to count: the bar says what to finish instead. */}
    <SaveBar summary={editor.incomplete.size || editor.limitInvalid ? null : editor.matchCount} blocker={blocker} saving={editor.saving} label={playlist ? 'Save' : 'Create'}
      onSave={() => void editor.save()} />
  </View>;
}

/**
 * The foot of the form, pinned over the gesture bar: what the rules find now (songs and length,
 * titleMedium emphasized) or, while a rule is unfinished, which one; why else Save waits; and Save, a filled button that stays
 * disabled until the form can be saved.
 */
function SaveBar({ summary, blocker, saving, label, onSave }: {
  summary: string | null; blocker: string | null; saving: boolean; label: string; onSave: () => void;
}) {
  const headline = summary ?? blocker ?? '';
  const supporting = summary ? blocker : null;
  const colors = useM3Colors();
  const { bottom } = useSafeAreaInsets();
  return <View style={[styles.saveBar, { backgroundColor: colors.surfaceContainer, paddingBottom: bottom + 12 }]}>
    <View style={styles.flex} accessible accessibilityLiveRegion="polite"
      accessibilityLabel={supporting ? `${headline}. ${supporting}` : headline}>
      <Text variant="titleMediumEmphasized" numberOfLines={2}>{headline}</Text>
      {supporting ? <Text variant="bodyMedium" color={colors.onSurfaceVariant} numberOfLines={2}>{supporting}</Text> : null}
    </View>
    <Button label={saving ? 'Saving…' : label} accessibilityLabel={saving ? `${label}, saving` : label}
      accessibilityHint={blocker ?? undefined} disabled={Boolean(blocker) || saving} onPress={onSave} />
  </View>;
}

function RuleDivider() {
  const colors = useM3Colors();
  return <View style={[styles.ruleDivider, { backgroundColor: colors.outlineVariant }]} />;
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

/**
 * A group: the form's one card, outlined on the page (so it reads as holding rules, and its
 * all-or-any shows as it does at the top of the form), its number as the overline, its rules as
 * the same plain blocks as the form's own, and adding to it or removing it.
 */
function GroupCard({ group, number, ratings, editor }: { group: DraftGroup; number: number; ratings: boolean; editor: Editor }) {
  return <Card variant="outlined" contentStyle={styles.card}>
    <CardHeader title={`Rule ${number} · Group`} remove="Remove group" onRemove={() => editor.removeRule(group.key)} />
    <MatchChoice value={group.match} onChange={match => editor.changeRule(group.key, () => ({ ...group, match }))} />
    {group.conditions.map(condition => <Fragment key={condition.key}>
      <RuleDivider />
      <RuleBlock title={`Rule ${number}.${group.conditions.indexOf(condition) + 1}`} condition={condition}
        ratings={ratings} incomplete={editor.incomplete.has(condition.key)}
        onChange={next => editor.changeCondition(group.key, condition.key, next)} />
    </Fragment>)}
    <Button variant="tonal" icon="plus" label="Add rule to group" disabled={!editor.canAdd} onPress={() => editor.addToGroup(group.key)}
      style={styles.addToGroup} />
  </Card>;
}

/** A card's overline (the rule's number, in `primary`) and its labelled Remove at the end. */
function CardHeader({ title, remove, onRemove }: { title: string; remove: string; onRemove: () => void }) {
  const colors = useM3Colors();
  return <View style={styles.cardHeader}>
    <Text variant="labelLargeEmphasized" color={colors.primary} accessibilityRole="header" numberOfLines={1} style={styles.flex}>{title}</Text>
    <Button variant="text" icon="trash" label="Remove" accessibilityLabel={remove} onPress={onRemove} />
  </View>;
}

/**
 * One rule, a plain block of the form: its number as the overline with Remove, its field and
 * how it compares side by side, then the value (and the end of a range, or the unit of a "in the
 * last"). While it is unfinished, the field it needs says so (`conditionHints`).
 */
function RuleBlock({ title, condition, ratings, incomplete, onChange }: {
  title: string; condition: DraftCondition; ratings: boolean; incomplete: boolean;
  onChange: (next: DraftCondition | null) => void;
}) {
  const info = fieldInfo[condition.field];
  const operators = operatorOptions(condition.field);
  const set = (next: Partial<DraftCondition>) => onChange({ ...condition, ...next });
  const unit = info.unit ? ` (${info.unit})` : '';
  const dateCount = info.kind === 'date' && (condition.op === 'inLast' || condition.op === 'notInLast');
  const hints = incomplete ? conditionHints(condition) : {};
  return <View style={styles.rule}>
    <CardHeader title={title} remove={`Remove rule, ${info.label}`} onRemove={() => onChange(null)} />
    {/* What is compared and how, side by side as one line of the rule; the value under them. */}
    <View style={styles.pair}>
      <View style={styles.flex}>
        <DropdownField label="Field" value={condition.field} options={fieldOptions(ratings, condition.field)}
          onChange={field => onChange(withField(condition, field))} />
      </View>
      {operators.length > 0 && <View style={styles.flex}>
        <DropdownField label="Condition" value={condition.op} options={operators} onChange={op => set({ op })} />
      </View>}
    </View>
    {info.kind === 'decade' ? <DropdownField label="Decade" value={condition.value} options={decadeOptions} onChange={value => set({ value })} />
      : info.kind === 'boolean' ? <DropdownField label="Value" value={condition.value} options={booleanOptions} onChange={value => set({ value })} />
        : <Field label={info.kind === 'date' && !dateCount ? 'Date (YYYY-MM-DD)' : `Value${unit}`} value={condition.value}
          onChange={value => set({ value })} numeric={info.kind === 'number' || dateCount} hint={hints.value} />}
    {info.kind === 'number' && condition.op === 'between' && <Field label={`To${unit}`} value={condition.to}
      onChange={to => set({ to })} numeric hint={hints.to} />}
    {dateCount && <DropdownField label="Unit" value={condition.unit} options={unitOptions} onChange={value => set({ unit: value })} />}
  </View>;
}

/**
 * An exposed dropdown field, filled like the form's text fields: `surfaceContainerHighest` with
 * its label small at the top, the choice under it, ▾ at the end and an indicator line along the
 * bottom (2 dp in `primary` while open). It opens the choices as a menu the field's width, at
 * most six and a half rows tall (a rule's field list scrolls by its field rather than running
 * to the screen's edge).
 */
function DropdownField<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly RuleOption<T>[]; onChange: (value: T) => void;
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
        style={[styles.dropdown, {
          backgroundColor: colors.surfaceContainerHighest,
          borderBottomColor: open ? colors.primary : colors.onSurfaceVariant, borderBottomWidth: open ? 2 : 1,
          paddingBottom: open ? 7 : 8,
        }]}>
        <View style={styles.flex}>
          <Text variant="bodySmall" color={accent} numberOfLines={1}>{label}</Text>
          <Text variant="bodyLarge" numberOfLines={1}>{current}</Text>
        </View>
        <Icon name="arrowtriangle.down.fill" size={24} color={accent} />
      </Pressable>
    </MenuAnchor>
    <DropdownMenu anchor={anchor} visible={open} onDismiss={() => setOpen(false)} matchAnchorWidth maxItems={6.5}
      entries={options.map(option => ({ title: option.label, selected: option.value === value, onPress: () => onChange(option.value) }))} />
  </>;
}

/** A text field of the form, which scrolls itself clear of the keyboard when it takes focus. */
function Field({ label, value, onChange, maxLength, numeric, multiline, supporting, error, hint }: {
  label: string; value: string; onChange: (value: string) => void; maxLength?: number; numeric?: boolean;
  /** Text that may run long (a description): it wraps, so it reads from its start. */
  multiline?: boolean;
  supporting?: string; error?: string | null;
  /** What an unfinished rule needs here. */
  hint?: FieldHint;
}) {
  if (hint) {
    if (hint.error) error = hint.text;
    else supporting = hint.text;
  }
  const reveal = useContext(RevealContext);
  const box = useRef<ViewRef>(null);
  return <View ref={box} collapsable={false}>
    <TextField label={label} value={value} onChangeText={onChange} maxLength={maxLength} supportingText={error ?? supporting} error={Boolean(error)}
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
  rule: { gap: 12, paddingVertical: 4 },
  ruleDivider: { height: StyleSheet.hairlineWidth * 2, marginVertical: 16 },
  addToGroup: { alignSelf: 'flex-start', marginTop: 4 },
  saveBar: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: gutter + 8, paddingTop: 12 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: -6, marginRight: -8, marginBottom: -4 },
  pair: { flexDirection: 'row', gap: 8 },
  wrap: { flexWrap: 'wrap', rowGap: 8 },
  dropdown: {
    minHeight: 56, borderTopLeftRadius: shape.extraSmall, borderTopRightRadius: shape.extraSmall,
    flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 16, paddingRight: 12, paddingTop: 8, overflow: 'hidden',
  },
  visibility: { borderRadius: shape.large, overflow: 'hidden' },
  visibilityRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingLeft: 16, paddingRight: 24, paddingVertical: 12, minHeight: 72 },
});
