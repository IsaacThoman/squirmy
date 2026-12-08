import type { ShareExpiry } from '@squirmy/contracts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Modal, Pressable, ScrollView, Share, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, ShownPageScheme, Text, shape, state, useM3Colors, withAlpha } from '../material';
import { shareExpiryChoices, shareLinkFailure, shareLinkMessage } from './shareLink';
import { closeShareLink, currentShareLink, subscribeShareLink, type ShareLinkRequest } from './shareLinkRequest';

/**
 * Android's share-link dialog, mounted once beside the player: it shows whenever `shareLink`
 * asks (from a menu or a page) and sits above everything, Now Playing included, as its own
 * window. iOS asks in an alert instead (`ShareLinkDialog.ios.tsx` renders nothing). It takes
 * the scheme of what it was opened from, as a sheet does: the cover-coloured page on screen, Now
 * Playing while it is open, or the app's own.
 */
export function ShareLinkDialogHost() {
  const request = useSyncExternalStore(subscribeShareLink, currentShareLink);
  // Keyed, so a new request starts from the default choice with no old failure.
  return request ? <ShownPageScheme sheet><ShareLinkDialog key={request.id} request={request} /></ShownPageScheme> : null;
}

/**
 * A Material dialog: how long the link should work as a radio list (7 days to start with, the
 * web's default), then Cancel and Share. The link is made with the dialog still open, so a
 * failure is said in it, in `error`, for another try; once made, the dialog closes and the
 * system's share sheet opens with the link, so the two never stack. Back and the scrim dismiss it.
 */
function ShareLinkDialog({ request }: { request: ShareLinkRequest }) {
  const colors = useM3Colors();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [choice, setChoice] = useState<ShareExpiry>('7d');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // A link that arrives after the dialog was dismissed is not shared.
  const open = useRef(true);
  useEffect(() => () => {
    open.current = false;
  }, []);
  const dismiss = () => closeShareLink(request.id);
  const confirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const url = await request.create(choice);
      if (!open.current) return;
      dismiss();
      void Share.share({ message: url }).catch(() => undefined);
    } catch (error) {
      if (!open.current) return;
      setFailure(shareLinkFailure(error));
      setBusy(false);
    }
  };
  return <Modal transparent visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={dismiss}>
    <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(colors.scrim, 0.32) }]} accessibilityLabel="Close" onPress={dismiss} />
    <View pointerEvents="box-none" style={[styles.center, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
      <View accessibilityViewIsModal style={[styles.dialog, { backgroundColor: colors.surfaceContainerHigh, width: Math.min(560, Math.max(280, window.width - 48)) }]}>
        <Text variant="headlineSmallEmphasized" accessibilityRole="header" style={styles.inset}>{`Share “${request.title}”`}</Text>
        <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
          <Text variant="bodyMedium" color={colors.onSurfaceVariant} style={styles.inset}>{shareLinkMessage}</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="How long the link works">
            {shareExpiryChoices.map(option => <Radio key={option.expiresIn} label={option.label} selected={choice === option.expiresIn}
              disabled={busy} onPress={() => setChoice(option.expiresIn)} />)}
          </View>
          {failure ? <Text variant="bodyMedium" color={colors.error} accessibilityLiveRegion="polite" style={styles.inset}>
            {`Couldn’t make a share link. ${failure}`}
          </Text> : null}
        </ScrollView>
        <View style={styles.actions}>
          <Button variant="text" label="Cancel" onPress={dismiss} />
          <Button variant="text" label={busy ? 'Sharing…' : 'Share'} accessibilityLabel={busy ? 'Share, making the link' : 'Share'}
            disabled={busy} onPress={() => void confirm()} />
        </View>
      </View>
    </View>
  </Modal>;
}

/** One choice: a radio button and its label, the whole row a 48 dp target with a ripple. */
function Radio({ label, selected, disabled, onPress }: { label: string; selected: boolean; disabled: boolean; onPress: () => void }) {
  const colors = useM3Colors();
  const tone = disabled ? withAlpha(colors.onSurface, state.disabledContent) : selected ? colors.primary : colors.onSurfaceVariant;
  return <Pressable onPress={onPress} disabled={disabled} accessibilityRole="radio" accessibilityLabel={label}
    accessibilityState={{ checked: selected, disabled }}
    android_ripple={{ color: withAlpha(colors.onSurface, state.pressed), foreground: true }} style={styles.radioRow}>
    <View style={[styles.radio, { borderColor: tone }]}>
      {selected ? <View style={[styles.radioDot, { backgroundColor: tone }]} /> : null}
    </View>
    <Text variant="bodyLarge" color={disabled ? withAlpha(colors.onSurface, state.disabledContent) : colors.onSurface} style={styles.radioLabel}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  dialog: { flexShrink: 1, borderRadius: shape.extraLarge, paddingTop: 24, paddingBottom: 20, gap: 16, overflow: 'hidden' },
  inset: { paddingHorizontal: 24 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { gap: 8 },
  radioRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingVertical: 8 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
  radioLabel: { flex: 1 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, paddingHorizontal: 24 },
});
