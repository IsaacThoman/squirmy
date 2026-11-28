import { useRouter } from 'expo-router';
import { closeSheet } from '../closeSheet';
import { SheetFrame, SheetNote } from '../SheetUI';

export function UploadsScreen() {
  const router = useRouter();
  return <SheetFrame title="Your Uploads" onClose={() => closeSheet(router)}>
    <SheetNote>Manage your uploads in Squirmy on the web.</SheetNote>
  </SheetFrame>;
}
