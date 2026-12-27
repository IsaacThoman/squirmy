import type { Artwork } from '@squirmy/contracts';
import { Image } from 'expo-image';
import { SymbolView, type AndroidSymbol } from 'expo-symbols';
import { useState, type ComponentProps } from 'react';
import { Platform, StyleSheet, View, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';
import { Symbol } from './material/Symbol';
import { useArtworkImage } from './data/artwork';
import { radii, useColors } from './theme';

type AppleSymbol = Extract<ComponentProps<typeof SymbolView>['name'], string>;

const material: Record<string, AndroidSymbol> = {
  'arrow.down': 'arrow_downward', 'arrow.up': 'arrow_upward', 'arrow.left': 'arrow_back', 'arrow.up.arrow.down': 'swap_vert',
  'checkmark': 'check', 'checkmark.circle.fill': 'check_circle', 'chevron.down': 'expand_more',
  'chevron.left': 'chevron_left', 'chevron.right': 'chevron_right', 'arrowtriangle.down.fill': 'arrow_drop_down',
  'chevron.up.chevron.down': 'unfold_more', 'clock': 'schedule', 'clock.arrow.circlepath': 'history',
  'ellipsis': 'more_vert', 'forward.fill': 'fast_forward', 'backward.fill': 'fast_rewind',
  'pause.fill': 'pause', 'play.fill': 'play_arrow', 'forward.end.fill': 'skip_next',
  'backward.end.fill': 'skip_previous', 'heart': 'favorite', 'heart.fill': 'favorite',
  'headphones': 'headphones', 'hifispeaker.fill': 'speaker', 'iphone': 'smartphone', 'ipad': 'tablet_mac', 'applewatch': 'watch', 'applewatch.slash': 'watch_off',
  'laptopcomputer': 'laptop_mac', 'laptopcomputer.and.iphone': 'devices', 'infinity': 'all_inclusive', 'line.3.horizontal': 'drag_handle', 'ellipsis.vertical': 'more_vert', 'opticaldisc': 'album', 'photo': 'image',
  'list.bullet': 'format_list_bulleted', 'magnifyingglass': 'search', 'music.note': 'music_note',
  'plus': 'add', 'plus.circle.fill': 'add_circle', 'repeat': 'repeat', 'repeat.1': 'repeat_one', 'shuffle': 'shuffle',
  'speaker.fill': 'volume_mute', 'speaker.wave.3.fill': 'volume_up', 'speaker.wave.2': 'volume_up', 'speaker.wave.2.fill': 'volume_up',
  'square.and.arrow.up': 'share', 'text.badge.plus': 'playlist_add', 'text.insert': 'playlist_play',
  'text.line.first.and.arrowtriangle.forward': 'playlist_play', 'text.line.last.and.arrowtriangle.forward': 'queue_music', 'trash': 'delete',
  'quote.bubble': 'lyrics', 'translate': 'translate', 'timer': 'timer', 'gauge.with.dots.needle.67percent': 'speed', 'waveform': 'graphic_eq', 'xmark': 'close', 'xmark.circle.fill': 'cancel',
  'square.grid.2x2': 'grid_view', 'square.grid.3x3': 'grid_on', 'square.grid.4x3.fill': 'view_comfy', 'person.crop.circle': 'account_circle', 'person.crop.circle.fill': 'account_circle',
  'person.crop.circle.badge.plus': 'person_add', 'server.rack': 'dns', 'arrow.left.arrow.right': 'swap_horiz',
  'rectangle.portrait.and.arrow.right': 'logout', 'safari': 'open_in_browser', 'globe': 'language', 'ticket': 'confirmation_number', 'music.note.list': 'library_music', 'music.note.house': 'home',
  'heart.slash': 'heart_broken', 'dot.radiowaves.left.and.right': 'radio', 'star': 'star', 'star.fill': 'star', 'star.slash': 'star_half',
  'square.stack': 'album', 'music.mic': 'person', 'minus.circle': 'remove_circle', 'gearshape': 'settings',
  'wifi': 'wifi', 'wifi.exclamationmark': 'wifi_off', 'antenna.radiowaves.left.and.right': 'signal_cellular_alt',
  'arrow.down.circle': 'download', 'arrow.down.circle.fill': 'download_done', 'arrow.down.circle.dotted': 'downloading',
  'wifi.slash': 'wifi_off', 'exclamationmark.circle': 'error', 'exclamationmark.circle.fill': 'error', 'arrow.clockwise': 'refresh', 'xmark.circle': 'cancel',
  'internaldrive': 'storage', 'e.square.fill': 'explicit', 'icloud.and.arrow.down': 'cloud_download', 'icloud.and.arrow.up': 'cloud_upload',
  'airplay.audio': 'cast_connected', 'appletv': 'tv', 'appletv.fill': 'tv',
  // Where this phone's own sound goes (player/audioRoute).
  'airpods': 'earbuds', 'airpods.gen3': 'earbuds', 'airpods.gen4': 'earbuds', 'airpods.pro': 'earbuds', 'airpodspro': 'earbuds',
  'airpods.max': 'headphones', 'airpodsmax': 'headphones', 'earpods': 'headset', 'beats.headphones': 'headphones',
  'beats.earphones': 'earbuds', 'beats.fitpro': 'earbuds', 'beats.powerbeats': 'earbuds', 'beats.powerbeats.pro': 'earbuds',
  'beats.powerbeats.pro.2': 'earbuds', 'beats.solobuds': 'earbuds', 'beats.studiobuds': 'earbuds', 'beats.studiobuds.plus': 'earbuds',
  'beats.pill': 'speaker', 'beats.pill.fill': 'speaker', 'homepod.fill': 'speaker', 'homepodmini.fill': 'speaker', 'car.fill': 'directions_car',
  'earbuds.stemless': 'earbuds', 'hifispeaker.2.fill': 'speaker_group', 'hifireceiver.fill': 'settings_input_component',
  'amplifier': 'speaker', 'audio.jack.stereo': 'cable', 'radio.fill': 'radio',
  'tv.and.hifispeaker.fill': 'connected_tv', 'gamecontroller.fill': 'sports_esports',
  'hearingdevice.ear': 'hearing', 'ear': 'hearing', 'tv': 'tv', 'display': 'desktop_mac', 'desktopcomputer': 'desktop_mac', 'airplayaudio': 'cast_connected',
  'arrow.counterclockwise': 'undo', 'arrow.triangle.2.circlepath': 'autorenew',
  'arrow.triangle.merge': 'merge_type', 'arrow.up.forward.square': 'open_in_new',
  'arrow.uturn.backward': 'undo', 'arrow.turn.down.right': 'subdirectory_arrow_right', 'calendar': 'calendar_month', 'chart.bar': 'bar_chart', 'checkmark.circle': 'check_circle',
  'chevron.backward': 'chevron_left', 'chevron.forward': 'chevron_right', 'chevron.up': 'keyboard_arrow_up', 'crown.fill': 'workspace_premium',
  'exclamationmark.triangle': 'warning', 'eye': 'visibility', 'eye.slash': 'visibility_off', 'folder': 'folder',
  'hand.raised': 'privacy_tip', 'paintbrush': 'palette',
  'gearshape.2': 'settings_applications', 'gearshape.fill': 'settings', 'guitars': 'piano',
  'hifispeaker': 'speaker', 'house.fill': 'home', 'info.circle': 'info',
  'moon.zzz': 'bedtime', 'moon.zzz.fill': 'bedtime', 'music.note.house.fill': 'home',
  'music.note.square.stack.fill': 'library_music', 'nosign': 'block', 'pause.circle': 'pause_circle',
  'link': 'link', 'doc.on.doc': 'content_copy', 'doc.text': 'description', 'pencil': 'edit', 'pencil.circle': 'edit', 'person.2': 'group', 'person.2.fill': 'group', 'person': 'person', 'person.slash': 'person_off',
  'bookmark': 'bookmark', 'bookmark.slash': 'bookmark_remove', 'line.3.horizontal.decrease': 'filter_list', 'line.3.horizontal.decrease.circle.fill': 'filter_alt',
  'key': 'key', 'person.badge.key': 'passkey', 'person.crop.circle.badge.minus': 'group_remove', 'person.crop.circle.badge.xmark': 'person_off', 'personalhotspot.slash': 'portable_wifi_off',
  'pin': 'push_pin', 'pin.fill': 'push_pin', 'pin.slash': 'wrong_location',
  'play.circle': 'play_circle', 'play.circle.fill': 'play_circle',
  'plus.square.on.square': 'add_to_photos', 'slider.horizontal.3': 'tune', 'slider.vertical.3': 'equalizer',
  'sparkles': 'auto_awesome', 'speaker.minus.fill': 'volume_down', 'speaker.plus.fill': 'volume_up',
  'qrcode': 'qr_code', 'square.stack.fill': 'album', 'stop.circle': 'stop_circle', 'wand.and.stars': 'auto_awesome',
  'waveform.path': 'graphic_eq',
};

/** The Material Symbol Android draws for an SF Symbol name, for icons drawn outside `Icon` (a Compose dialog's). */
export function materialSymbol(name: string): AndroidSymbol {
  return material[name] ?? 'help';
}

export function Icon({ name, size = 22, color, style, filled }: {
  name: string;
  size?: number;
  color?: ColorValue;
  style?: StyleProp<ViewStyle>;
  /** Android: the filled Material Symbol (a selected tab or toggle). Defaults to whether the SF name is a `.fill` one; iOS draws the SF name as given. */
  filled?: boolean;
}) {
  const colors = useColors();
  const alternate = materialSymbol(name);
  // Android draws Material Symbols Rounded from the bundled font: an SF Symbol's `.fill` is the filled style.
  if (Platform.OS === 'android') return <Symbol name={alternate} size={size} color={color ?? colors.text} filled={filled ?? /\.fill\b/.test(name)} style={style} />;
  return <SymbolView
    name={{ ios: name as AppleSymbol, android: alternate, web: alternate }}
    style={[{ width: size, height: size }, style]}
    accessibilityElementsHidden
    importantForAccessibility="no"
    size={size}
    tintColor={color ?? colors.text}
    weight="medium"
    resizeMode="scaleAspectFit"
  />;
}

export const coverTransitionMs = 120;

/** Artwork from the server, its placeholder while it loads, or a note on the surface color without any. */
export function Cover({ artwork, size, style, radius = radii.tile, icon = 'music.note', holdPrevious = false, onLoadArtwork }: {
  artwork: Artwork | null | undefined;
  size: number;
  style?: ComponentProps<typeof Image>['style'];
  radius?: number;
  icon?: string;
  /**
   * For a cover that changes in place (the mini-player's): the cover before stays until the new
   * one has decoded, rather than the view clearing to the blurred placeholder in between.
   */
  holdPrevious?: boolean;
  onLoadArtwork?: (id: string) => void;
}) {
  const colors = useColors();
  const image = useArtworkImage(artwork, size);
  // A cover the server cannot deliver (its source is gone) gets the placeholder, not an empty frame.
  const [failed, setFailed] = useState<string | null>(null);
  const frame = { width: size, height: size, borderRadius: radius, backgroundColor: colors.surface };
  if (!image || failed === image.source.uri) {
    return <View style={[frame, styles.empty, style as StyleProp<ViewStyle>]}>
      <Icon name={icon} size={Math.max(14, size * 0.34)} color={colors.quiet} />
    </View>;
  }
  return <Image
    source={image.source}
    placeholder={image.placeholder}
    placeholderContentFit="cover"
    contentFit="cover"
    cachePolicy="memory-disk"
    recyclingKey={holdPrevious ? undefined : artwork?.id}
    transition={coverTransitionMs}
    onLoad={onLoadArtwork && artwork ? event => {
      if (event.source.url === image.source.uri || event.source.url === image.source.cacheKey) onLoadArtwork(artwork.id);
    } : undefined}
    onError={() => {
      setFailed(image.source.uri ?? null);
      if (artwork) onLoadArtwork?.(artwork.id);
    }}
    style={[frame, style]}
  />;
}

const styles = StyleSheet.create({ empty: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' } });
