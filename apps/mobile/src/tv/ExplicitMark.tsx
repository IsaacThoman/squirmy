import { Icon } from '../ui';
import { colors } from './theme';

/**
 * The explicit mark after a song's title, the system's `e.square.fill` as the phone draws it,
 * sized to the TV's text. Hidden from VoiceOver; a row that needs to say it says so itself.
 */
export function ExplicitMark({ color = colors.secondary, size = 26 }: { color?: string; size?: number }) {
  return <Icon name="e.square.fill" size={size} color={color} />;
}
