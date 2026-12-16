/**
 * Keep controls of a covered Android layer out of both TalkBack and hardware keyboard
 * navigation. Our react-native-tvos Android View manager uses tvFocusable to block
 * descendant focus. aria-hidden alone only affects accessibility services.
 *
 * The layer itself has no action. Only its visible children should be announced.
 */
export function layerAccess(visible: boolean) {
  return {
    'aria-hidden': !visible,
    importantForAccessibility: visible ? 'no' : 'no-hide-descendants',
    tvFocusable: visible,
  } as const;
}
