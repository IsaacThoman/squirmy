import { Host, HStack, Image, Menu, Text, Toggle } from '@expo/ui/swift-ui';
import {
  accessibilityHidden, accessibilityLabel, buttonStyle, contentShape, dynamicTypeSize, font, foregroundStyle,
  lineLimit, menuIndicator, menuOrder, padding, shapes,
} from '@expo/ui/swift-ui/modifiers';
import { StyleSheet, View } from 'react-native';
import { useColors } from '../theme';
import type { InfoMenu } from './InfoMenuButton';

/**
 * Native SwiftUI inline menu on a collection header's facts line (iOS): looks like the header's
 * secondary facts text ("Mix · Last 90 Days") with a quiet trailing chevron, and opens a native
 * checked menu on tap without adding any pill, box, or extra vertical space.
 */
export function InfoMenuButton({ menu, beside, wide }: { menu: InfoMenu; beside: boolean; wide: boolean }) {
  const colors = useColors();
  const text = menu.prefix ? `${menu.prefix} · ${menu.value}` : menu.value;
  // Vertical padding inside the menu's hit shape brings the touch target to 44 pt while
  // compensating margins keep the visual baseline aligned with `AlbumMetadata`'s `factsLine`.
  const hitPad = 12;
  const topSpace = wide ? 10 : beside ? 8 : 2;
  return (
    <View style={[styles.wrap, beside ? styles.beside : styles.centered, { marginTop: topSpace - hitPad, marginBottom: -hitPad }]}>
      <Host ignoreSafeArea="container" matchContents>
        <Menu
          label={
            <HStack spacing={4} modifiers={[padding({ vertical: hitPad }), contentShape(shapes.rectangle())]}>
              <Text modifiers={[
                foregroundStyle(colors.muted),
                font({ size: wide ? 15 : 13, weight: 'semibold' }),
                lineLimit(1),
              ]}>
                {text}
              </Text>
              <Image
                systemName="chevron.down"
                size={wide ? 11 : 10}
                color={colors.muted}
                modifiers={[accessibilityHidden(true)]}
              />
            </HStack>
          }
          modifiers={[
            buttonStyle('plain'),
            menuIndicator('hidden'),
            menuOrder('fixed'),
            dynamicTypeSize({ max: 'accessibility2' }),
            accessibilityLabel(menu.label),
          ]}
        >
          {menu.choices.map(choice => (
            <Toggle key={choice.id} isOn={choice.checked ?? false} onIsOnChange={() => {
              if (!choice.checked) choice.onPress();
            }}>
              <Text>{choice.title}</Text>
            </Toggle>
          ))}
        </Menu>
      </Host>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexShrink: 1 },
  beside: { alignSelf: 'flex-start' },
  centered: { alignSelf: 'center' },
});
