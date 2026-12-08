import { Redirect } from 'expo-router';
import { materialGalleryEnabled } from '../../src/dev/gallery';

export default function MaterialGalleryRoute() {
  if (!materialGalleryEnabled) return <Redirect href="/" />;
  const { MaterialGallery } = require('../../src/dev/MaterialGallery') as typeof import('../../src/dev/MaterialGallery');
  return <MaterialGallery />;
}
