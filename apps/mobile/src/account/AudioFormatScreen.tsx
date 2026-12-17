import { audioTierLabel, canFetch } from '@squirmy/client-core';
import type { AudioFormatRule } from '@squirmy/contracts';
import { useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import {
  acquireOnDemandNote, atmosCapable, audioFormatDetail, audioFormatMoved, audioFormatOrderNote, audioFormatRules, audioFormatSpoken,
  nudgeAudioFormat, setAcquireOnDemand,
} from '../audioFormats';
import { closeSheet } from '../closeSheet';
import { useViewer } from '../downloads/DownloadsProvider';
import { announce } from '../inlineFeedback';
import { haptics, IconButton, ListItem, Text, useM3Colors } from '../material';
import { supportedCodecs } from '../player/engine';
import { deviceNoun } from '../thisDevice';
import { useAccount } from './AccountProvider';
import { ActionItem, SectionLoading, SettingsPage, SettingsSection, SwitchItem } from './SettingsList';
import { useSettingsScreen } from './settings';

/**
 * Settings → Audio format on Android, a page of its own as Android's settings open one: the four
 * formats in the order Squirmy prefers them, each moved a place up or down by its arrows, then a
 * switch for each saying whether it is fetched on demand when an album lacks it, for someone who
 * may fetch music. Each change is saved at once. iOS pushes its own inside the Settings sheet
 * (`AudioFormatPage`).
 */
export function AudioFormatScreen() {
  const router = useRouter();
  const colors = useM3Colors();
  const { state } = useAccount();
  const { settings, settingsFailure, update, errors } = useSettingsScreen();
  const viewer = useViewer();
  if (state.status === 'signedIn' && state.server.external) return null;
  const rules = audioFormatRules(settings);
  const capable = atmosCapable(supportedCodecs());
  const device = deviceNoun();
  const save = (audioFormats: AudioFormatRule[]) => update({ audioFormats });
  const move = (rule: AudioFormatRule, delta: -1 | 1) => {
    const next = nudgeAudioFormat(rules, rule.tier, delta);
    if (!next) return;
    haptics.segmentTick();
    save(next);
    // The row moved out from under TalkBack's focus: it says where it went.
    announce(audioFormatMoved(rule, next.indexOf(next.find(item => item.tier === rule.tier)!), next.length));
  };
  return <SettingsPage title="Audio format" onBack={() => closeSheet(router)}>
    {settings ? <>
      <SettingsSection title="Order" footer={audioFormatOrderNote(device)} error={errors.playback}>
        {rules.map((rule, index) => {
          const label = audioTierLabel(rule.tier);
          const detail = audioFormatDetail(rule.tier, capable, device);
          return <ListItem key={rule.tier} headline={label} supporting={detail}
            accessibilityLabel={audioFormatSpoken(rule, index, rules.length, detail)}
            leading={{ node: <Text variant="titleMedium" color={colors.onSurfaceVariant} style={styles.rank}>{String(index + 1)}</Text> }}
            trailing={<View style={styles.moves}>
              <IconButton icon="arrow.up" accessibilityLabel={`Move ${label} up`} disabled={index === 0} onPress={() => move(rule, -1)} />
              <IconButton icon="arrow.down" accessibilityLabel={`Move ${label} down`} disabled={index === rules.length - 1}
                onPress={() => move(rule, 1)} />
            </View>} />;
        })}
      </SettingsSection>
      {canFetch(viewer) && <SettingsSection title="Acquire on demand" footer={acquireOnDemandNote}>
        {rules.map(rule => <SwitchItem key={rule.tier} headline={audioTierLabel(rule.tier)} value={rule.acquireOnDemand}
          onChange={on => save(setAcquireOnDemand(rules, rule.tier, on))} />)}
      </SettingsSection>}
    </> : settingsFailure
      ? <SettingsSection error={settingsFailure.description}>
        {settingsFailure.retry && <ActionItem headline="Try again" icon="arrow.clockwise" onPress={settingsFailure.retry} />}
      </SettingsSection>
      : <SectionLoading label="Loading settings" />}
  </SettingsPage>;
}

const styles = StyleSheet.create({
  rank: { width: 24, textAlign: 'center', fontVariant: ['tabular-nums'] },
  moves: { flexDirection: 'row', alignItems: 'center' },
});
