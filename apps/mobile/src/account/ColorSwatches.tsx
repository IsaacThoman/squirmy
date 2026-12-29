import { Button, HStack } from '@expo/ui/swift-ui';
import { accessibilityAddTraits, accessibilityLabel, background, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import { isDarkColor } from '../backgroundShades';
import { hitShape, plainButton, Symbol } from '../native/Controls';

/** A form row of colours to pick one from, a check mark on the one in use. */
export function ColorSwatches<T extends string>({ options, value, onChange, borderColor }: {
  options: readonly { value: T; label: string; color: string }[]; value: string; onChange: (value: T) => void;
  /** Optional 1pt ring colour around each swatch so white or black swatches stand off the row. */
  borderColor?: string;
}) {
  return <HStack spacing={0}>
    {options.map(option => {
      const checkColor = borderColor && !isDarkColor(option.color) ? '#000000' : '#FFFFFF';
      const disc = <HStack modifiers={[frame({ width: 32, height: 32 }), background(option.color, shapes.circle())]}>
        {option.value === value && <Symbol name="checkmark" size={17} color={checkColor} />}
      </HStack>;
      return <Button key={option.value} onPress={() => onChange(option.value)}
        modifiers={[plainButton, accessibilityLabel(option.label), ...option.value === value ? [accessibilityAddTraits(['isSelected'])] : []]}>
        <HStack modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape]}>
          {borderColor
            ? <HStack modifiers={[frame({ width: 34, height: 34 }), background(borderColor, shapes.circle())]}>{disc}</HStack>
            : disc}
        </HStack>
      </Button>;
    })}
  </HStack>;
}
