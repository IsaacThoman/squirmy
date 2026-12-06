import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArtworkSurface, createThemedStyles, radii, useColors } from '../theme';
import { Focusable } from '../tv/Focusable';
import { colors as tvColors } from '../tv/theme';
import type { useAcquireFormats } from './useAcquireFormats';

const isTV = Platform.isTV;
type Props = ReturnType<typeof useAcquireFormats>['picker'];

export function AcquireFormatsPicker(props: Props) {
  return <Modal transparent visible={props.open} animationType={isTV ? 'fade' : 'slide'} onRequestClose={props.close}
    statusBarTranslucent navigationBarTranslucent>
    <ArtworkSurface on={false}><PickerContent {...props} /></ArtworkSurface>
  </Modal>;
}

function PickerContent({ close, select, loading, failed, options, retry }: Props) {
  const colors = useColors();
  const styles = useStyles();
  const { bottom } = useSafeAreaInsets();
  return <View style={styles.backdrop}>
    <Pressable accessible={false} focusable={false} style={StyleSheet.absoluteFill} onPress={close} />
    <View accessibilityViewIsModal style={[styles.sheet, !isTV && { paddingBottom: Math.max(16, bottom + 8) }]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>Get another format</Text>
        <PickerButton label="Cancel" onPress={close} preferredFocus />
      </View>
      {loading ? <View style={styles.loading} accessibilityLiveRegion="polite">
        <ActivityIndicator color={isTV ? tvColors.secondary : colors.muted} />
        <Text style={styles.detail}>Checking available formats…</Text>
      </View> : failed ? <View style={styles.error}>
        <Text accessibilityRole="alert" style={styles.detail}>Couldn’t check available formats.</Text>
        <PickerButton label="Retry" onPress={retry} />
      </View> : options.length === 0 ? (
        <Text style={styles.detail}>No additional formats are available from your providers for this album.</Text>
      ) : <ScrollView style={styles.list} contentContainerStyle={styles.rows}>
        {options.map(option => <PickerButton key={option.tier} label={option.label} detail={option.detail}
          disabled={option.disabled} onPress={() => select(option)} />)}
      </ScrollView>}
    </View>
  </View>;
}

function PickerButton({ label, detail, disabled, onPress, preferredFocus }: {
  label: string; detail?: string; disabled?: boolean; onPress: () => void; preferredFocus?: boolean;
}) {
  const styles = useStyles();
  const words = (focused: boolean) => <>
    <Text style={[styles.label, focused && styles.focusedText]}>{label}</Text>
    {detail && <Text style={[styles.detail, focused && styles.focusedDetail]}>{detail}</Text>}
  </>;
  const state = { disabled };

  return isTV
    ? <Focusable accessibilityRole="button" accessibilityState={state} disabled={disabled} onPress={onPress}
      focusable={!disabled} hasTVPreferredFocus={preferredFocus} remember={false} scale={1.02}
      liftStyle={({ focused }) => [styles.button, disabled && styles.disabled, focused && styles.focused]}>
      {({ focused }) => words(focused)}
    </Focusable>
    : <Pressable accessibilityRole="button" accessibilityState={state} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, disabled && styles.disabled, pressed && styles.pressed]}>
      {words(false)}
    </Pressable>;
}

const useStyles = createThemedStyles(colors => StyleSheet.create({
  backdrop: { flex: 1, justifyContent: isTV ? 'center' : 'flex-end', backgroundColor: '#00000080' },
  sheet: {
    backgroundColor: isTV ? tvColors.background : colors.sheet, maxHeight: '80%',
    padding: isTV ? 36 : 16, gap: isTV ? 18 : 10,
    ...(isTV ? { width: 780, alignSelf: 'center', borderRadius: 24 } : { borderTopLeftRadius: 24, borderTopRightRadius: 24 }),
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  title: { flexShrink: 1, color: isTV ? tvColors.text : colors.text, fontSize: isTV ? 38 : 20, fontWeight: '700' },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  error: { alignItems: 'flex-start', gap: 10 },
  list: { flexGrow: 0 },
  rows: { gap: isTV ? 12 : 6, padding: isTV ? 12 : 0 },
  button: {
    justifyContent: 'center', gap: 2, minHeight: isTV ? 70 : 44, paddingHorizontal: isTV ? 24 : 14,
    paddingVertical: isTV ? 10 : 8, borderRadius: radii.card, backgroundColor: isTV ? tvColors.platter : colors.overlay,
  },
  label: { color: isTV ? tvColors.text : colors.text, fontSize: isTV ? 29 : 16, fontWeight: '600' },
  detail: { color: isTV ? tvColors.secondary : colors.muted, fontSize: isTV ? 23 : 14 },
  disabled: { opacity: 0.65 },
  pressed: { opacity: 0.73 },
  focused: { backgroundColor: tvColors.focused },
  focusedText: { color: tvColors.onFocused },
  focusedDetail: { color: tvColors.onFocusedSecondary },
}));
