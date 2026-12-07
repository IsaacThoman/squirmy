import { Platform } from 'react-native';

/**
 * The Material component gallery (`/dev/material`) and its row benchmark (`/dev/material-bench`):
 * Android development builds, and release builds bundled with `EXPO_PUBLIC_SQUIRMY_GALLERY=1`
 * for measuring (the condition is inlined when bundling, so other builds leave them out).
 */
export const materialGalleryEnabled = Platform.OS === 'android' && (__DEV__ || process.env.EXPO_PUBLIC_SQUIRMY_GALLERY === '1');
