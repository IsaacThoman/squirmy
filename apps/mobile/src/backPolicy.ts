/**
 * Whether back has something to do inside the app: React Navigation can go back somewhere (a
 * pushed page or sheet to close, or Library and Search going back to Home). Until navigation is
 * ready, the app keeps back. Where this is false, Android takes back itself and shows its
 * back-to-home preview (see `AppBackPolicy` in systemBack.tsx).
 */
export function appTakesBack(navigation: { isReady(): boolean; canGoBack(): boolean }): boolean {
  return !navigation.isReady() || navigation.canGoBack();
}
