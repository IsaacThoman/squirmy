import { requireNativeView } from 'expo';
import type { ReactNode } from 'react';
import type { ColorValue } from 'react-native';

/** The first child is the app mark. The rest are SwiftUI form sections. */
export const AuthFormView = requireNativeView<{
  title: string;
  message: string;
  mutedColor: ColorValue;
  hasBar: boolean;
  children: ReactNode;
}>('SquirmyLists', 'AuthFormView');
