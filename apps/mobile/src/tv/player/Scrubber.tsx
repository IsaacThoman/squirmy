import { formatDuration, formatRemaining } from '@squirmy/client-core';
import { memo, useCallback, useImperativeHandle, type Ref, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Animated, Pressable, StyleSheet, TVFocusGuideView, useTVEventHandler, type TVRemoteEvent } from 'react-native';
import { useCurrentDurationMs, useCurrentEntryId, usePlaybackActions, usePositionEvery } from '../../playback';
import { seekLanded } from '../../player/scrub';
import { focusMemory } from '../Focusable';
import { tv } from '../theme';
import { PlayerTimeline } from '../../../modules/tv-menu/player';
import { progressOf, seekSettleMs, seekStep, steppedPosition } from './model';

const barWidth = 1920 - tv.gutter * 2;
export type ScrubberRef = { requestTVFocus: () => void };

type Props = {
  ref?: Ref<ScrubberRef>;
  opacity?: Animated.Value;
  /** False while the controls are faded away: the first press only brings them back. */
  awake: () => boolean;
  disabled?: boolean;
  /** Ticks only while Now Playing is on screen. */
  live: boolean;
  hasTVPreferredFocus?: boolean;
};

/**
 * The playhead, the only part of Now Playing that changes with the clock, so the only part that
 * re-renders four times a second. Focused, left and right on the remote move the playhead ten
 * seconds a press (thirty while held), and playback follows once the presses stop; select plays
 * and pauses, as in the system's players.
 */
export const Scrubber = memo(function Scrubber({ ref, opacity, awake, disabled, live, hasTVPreferredFocus }: Props) {
  const position = usePositionEvery(250, live);
  const duration = useCurrentDurationMs();
  const entryId = useCurrentEntryId();
  const actions = usePlaybackActions();
  const [focused, setFocused] = useState(false);
  // Release preferred focus once placed so 4 Hz position updates do not pull focus back from other controls or the sidebar.
  const [placed, setPlaced] = useState(false);
  const hit = useRef<ComponentRef<typeof Pressable> & { requestTVFocus?: () => void }>(null);
  useImperativeHandle(ref, () => ({ requestTVFocus: () => hit.current?.requestTVFocus?.() }), []);
  // Where the remote has moved the playhead, before playback seeks there.
  const [preview, setPreview] = useState<number | null>(null);
  // Where playback was sent, shown until it reports a position near it.
  const [landing, setLanding] = useState<number | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seekable = !disabled && duration > 0;

  // Discard any in-flight scrub or landing when playback moves to another song.
  useEffect(() => {
    clearTimeout(settle.current);
    setPreview(null);
    setLanding(null);
  }, [entryId]);
  useEffect(() => {
    if (landing !== null && seekLanded(position, landing)) setLanding(null);
  }, [landing, position]);
  // A seek that never lands (refused, or another device gone) lets the clock show again.
  useEffect(() => {
    if (landing === null) return;
    const timer = setTimeout(() => setLanding(null), 4000);
    return () => clearTimeout(timer);
  }, [landing]);
  useEffect(() => () => {
    clearTimeout(settle.current);
    if (focusMemory.last && focusMemory.last === hit.current) focusMemory.last = null;
  }, []);
  const shown = preview ?? landing ?? position;
  const latest = useRef({ shown, seekable, duration, focused, actions });
  latest.current = { shown, seekable, duration, focused, actions };

  const commit = useCallback((to: number) => {
    clearTimeout(settle.current);
    setPreview(null);
    setLanding(to);
    latest.current.actions.seek(to);
  }, []);

  useTVEventHandler(useCallback((event: TVRemoteEvent) => {
    const { focused: on, seekable: can, shown: from, duration: length } = latest.current;
    if (!on || !can || !awake()) return;
    const step = seekStep(event.eventType);
    if (step === null) return;
    // A tap reports once, when it ends; a hold reports when it begins and again when it ends.
    const held = event.eventType.startsWith('long');
    const action = String(event.eventKeyAction);
    if (held ? action !== '0' : action === '0') return;
    const to = steppedPosition(from, step, length);
    latest.current.shown = to;
    setPreview(to);
    clearTimeout(settle.current);
    settle.current = setTimeout(() => commit(to), seekSettleMs);
  }, [awake, commit]));

  const select = () => {
    if (!awake()) return;
    if (preview !== null && latest.current.seekable) return commit(preview);
    actions.playPause();
  };

  const progress = progressOf(shown, duration);
  const elapsed = formatDuration(Math.min(shown, duration || shown));
  return <TVFocusGuideView trapFocusLeft trapFocusRight style={styles.guide}>
    <Pressable
      ref={hit}
      accessibilityRole="adjustable"
      accessibilityLabel="Playback position"
      accessibilityValue={{ text: `${elapsed} of ${formatDuration(duration)}` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (!seekable) return;
        commit(steppedPosition(shown, nativeEvent.actionName === 'increment' ? 10_000 : -10_000, duration));
      }}
      hasTVPreferredFocus={hasTVPreferredFocus && !placed}
      onFocus={() => {
        setFocused(true);
        setPlaced(true);
        // What the sidebar gives focus back to when Menu collapses it, as for the kit's `Focusable`.
        focusMemory.last = hit.current;
      }}
      onBlur={() => {
        setFocused(false);
        if (preview !== null && latest.current.seekable) commit(preview);
      }}
      onPress={select}
      tvParallaxProperties={{ enabled: false }}
      style={styles.hit}
    >
      <Animated.View style={{ opacity }} pointerEvents="none">
        <PlayerTimeline style={styles.hit} progress={progress} active={focused} preview={preview !== null}
          elapsed={elapsed} remaining={duration > 0 ? formatRemaining(shown, duration) : ''} />
      </Animated.View>
    </Pressable>
  </TVFocusGuideView>;
});

const styles = StyleSheet.create({
  guide: { width: barWidth, alignSelf: 'center' },
  hit: { width: barWidth, height: 70 },
});
