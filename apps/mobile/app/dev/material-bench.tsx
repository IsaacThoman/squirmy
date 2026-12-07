import { Redirect } from 'expo-router';
import { materialGalleryEnabled } from '../../src/dev/gallery';

export default function MaterialBenchRoute() {
  if (!materialGalleryEnabled) return <Redirect href="/" />;
  const { MaterialBench } = require('../../src/dev/MaterialBench') as typeof import('../../src/dev/MaterialBench');
  return <MaterialBench />;
}
