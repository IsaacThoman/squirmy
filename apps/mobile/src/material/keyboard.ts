import { useEffect, useState, type ComponentRef, type RefObject } from 'react';
import { Dimensions, Keyboard, TextInput, type ScrollView } from 'react-native';

/**
 * How much of the screen's bottom the soft keyboard covers, the navigation bar under it
 * included (its `height` leaves that out). Edge to edge, the window no longer resizes for the keyboard, and
 * `KeyboardAvoidingView` measures against the wrong frame: pad a form's page by this instead.
 * Given the page's scroll view, it then scrolls the focused field (and `below` dp under it, room
 * for its supporting text and the button after it) above the keyboard; moving between fields
 * after that, the shrunken scroll view keeps the new one in sight itself.
 */
export function useKeyboardInset(scroll?: RefObject<ComponentRef<typeof ScrollView> | null>, below = 96): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', event =>
      setHeight(Math.max(0, Dimensions.get('screen').height - event.endCoordinates.screenY)));
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    if (!height || !scroll) return;
    // Once the padding has been laid out.
    const timer = setTimeout(() => {
      const input = TextInput.State.currentlyFocusedInput();
      if (input) scroll.current?.scrollResponderScrollNativeHandleToKeyboard(input, below, true);
    }, 50);
    return () => clearTimeout(timer);
  }, [below, height, scroll]);
  return height;
}
