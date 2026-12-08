import { useLocalSearchParams } from 'expo-router';
import { CustomMixSheet } from '../src/library/CustomMixSheet';

export default function CustomMixRoute() {
  const { id, template } = useLocalSearchParams<{ id?: string; template?: string }>();
  return <CustomMixSheet id={id || undefined} template={template || undefined} />;
}
export { SheetError as ErrorBoundary } from '../src/ScreenError';
