import type { MixTemplateId } from '@squirmy/client-core';
import type { MixDetail } from '@squirmy/contracts';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showAlert } from '../dialog';
import { Button, LoadingIndicator, Text, gutter, shape, useKeyboardInset, useM3Colors } from '../material';
import { SystemBack } from '../systemBack';
import { Icon } from '../ui';
import { CustomMixHeader } from './CustomMixChrome';
import {
  buildLabel, initialSteps, PreviewView, ScheduleView, SoundView, StartCanvas, stepTitle, StudioView, togglePick, type StudioStep,
} from './CustomMixStudio.android';
import type { StarterSeed } from './customMix';
import { useCustomMixEditor } from './useCustomMixEditor';

/**
 * A custom mix's editor as a Material full-screen dialog (Android): a stack of views under one
 * top app bar. A new mix starts on the start canvas (artists, albums or songs to start from, or a
 * blueprint), then the studio; Sound & filters, Refresh & order and the full preview open a step
 * deeper. Close (✕) at the root, back (←) deeper, and the system's back pops one step at a time.
 * Create or Save sits at the end of the bar once there is a mix to save. The same editor as iOS's
 * form (`useCustomMixEditor`); the views are in `CustomMixStudio.android.tsx`.
 */
export function CustomMixForm({ mix, template, onClose, onSaved }: {
  mix?: MixDetail; template?: MixTemplateId; onClose: () => void; onSaved: (mix: MixDetail, created: boolean) => void;
}) {
  const colors = useM3Colors();
  const { bottom } = useSafeAreaInsets();
  const [steps, setSteps] = useState<StudioStep[]>(() => initialSteps(Boolean(mix), Boolean(template)));
  const step = steps[steps.length - 1]!;
  // Each start (picked seeds or a blueprint) starts the studio over.
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState<StarterSeed[]>([]);
  const editor = useCustomMixEditor({ mix, template, onSaved, preview: step !== 'start' });
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboard = useKeyboardInset(scroll);
  const deeper = steps.length > 1;
  const push = (next: StudioStep) => setSteps(current => [...current, next]);
  const pop = () => setSteps(current => (current.length > 1 ? current.slice(0, -1) : current));
  // Back from a detail page keeps the draft. Leaving the studio loses it, even
  // when the destination is the start canvas in this same dialog.
  const leavingDraft = step === 'studio' && editor.changed;
  const back = () => {
    const exit = deeper ? pop : onClose;
    if (!leavingDraft) return exit();
    if (editor.saving) return;
    showAlert('Discard changes?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: exit },
    ]);
  };
  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [step]);
  const begin = (start: () => void) => {
    start();
    setRound(count => count + 1);
    push('studio');
  };
  const label = mix ? 'Save' : 'Create';
  const action = step === 'start' ? undefined : editor.saving ? <LoadingIndicator size={36} accessibilityLabel={`${label}, saving`} />
    : <Button variant="text" label={label} accessibilityHint={editor.blocker ?? undefined} disabled={Boolean(editor.blocker)}
      onPress={() => void editor.save()} style={styles.barAction} />;
  return <View style={[styles.page, { backgroundColor: colors.surface, paddingBottom: keyboard }]}>
    <SystemBack enabled={deeper || leavingDraft} onBack={back} />
    <CustomMixHeader title={stepTitle(step, Boolean(mix))} icon={deeper ? 'arrow.left' : 'xmark'} iconLabel={deeper ? 'Back' : 'Close'}
      onClose={back} action={action} />
    {editor.failure ? <View style={[styles.problem, { backgroundColor: colors.errorContainer }]} accessibilityLiveRegion="polite">
      <Icon name="exclamationmark.circle" size={20} color={colors.onErrorContainer} />
      <Text variant="bodyMedium" color={colors.onErrorContainer} style={styles.flex}>{editor.failure}</Text>
    </View> : null}
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={styles.flex}
      contentContainerStyle={{ paddingBottom: (step === 'start' && picked.length ? 16 : bottom) + 24 }}>
      {step === 'start' && <StartCanvas picked={picked} onToggle={seed => setPicked(current => togglePick(current, seed))}
        onTemplate={id => begin(() => editor.applyTemplate(id))} />}
      {step === 'studio' && <StudioView key={round} editor={editor} onOpen={push} />}
      {step === 'sound' && <SoundView editor={editor} />}
      {step === 'schedule' && <ScheduleView editor={editor} />}
      {step === 'preview' && <PreviewView editor={editor} />}
    </ScrollView>
    {step === 'start' && picked.length > 0 ? <View style={[styles.footer, { paddingBottom: keyboard ? 12 : bottom + 12, backgroundColor: colors.surfaceContainer }]}>
      <Button variant="filled" size="m" fill label={buildLabel(picked)} onPress={() => begin(() => editor.applySeeds(picked, []))} />
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  flex: { flex: 1 },
  barAction: { alignSelf: 'center' },
  problem: { flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: gutter, marginBottom: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: shape.medium },
  footer: { paddingHorizontal: gutter, paddingTop: 12 },
});
