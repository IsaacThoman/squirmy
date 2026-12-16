/** The first or last IME keystroke can fall outside compositionstart/compositionend. */
export const isComposing = (event: KeyboardEvent) => event.isComposing || event.keyCode === 229
