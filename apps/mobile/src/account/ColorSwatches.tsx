import { Button, HStack } from '@expo/ui/swift-ui';
import { accessibilityAddTraits, accessibilityLabel, background, frame, shapes } from '@expo/ui/swift-ui/modifiers';
import { hitShape, plainButton, Symbol } from '../native/Controls';

/** A form row of colours to pick one from, a check mark on the one in use. The colours carry a white symbol. */
export function ColorSwatches<T extends string>({ options, value, onChange }: {
  options: readonly { value: T; label: string; color: string }[]; value: string; onChange: (value: T) => void;
}) {
  return <HStack spacing={0}>
    {options.map(option => <Button key={option.value} onPress={() => onChange(option.value)}
      modifiers={[plainButton, accessibilityLabel(option.label), ...option.value === value ? [accessibilityAddTraits(['isSelected'])] : []]}>
      <HStack modifiers={[frame({ maxWidth: Infinity, minHeight: 44 }), hitShape]}>
        <HStack modifiers={[frame({ width: 32, height: 32 }), background(option.color, shapes.circle())]}>
          {option.value === value && <Symbol name="checkmark" size={17} color="#FFFFFF" />}
        </HStack>
      </HStack>
    </Button>)}
  </HStack>;
}
