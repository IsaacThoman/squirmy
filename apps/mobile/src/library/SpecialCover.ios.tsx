import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, View } from 'react-native';
import { Icon } from '../ui';
import { specialCovers, type Collection } from './collections';

/** A built-in list's cover on iOS (Liked Songs, history): its gradient, two rings and its symbol. */
export function SpecialCover({ special, size, radius }: { special: NonNullable<Collection['special']>; size: number; radius: number }) {
  const gradient = specialCovers[special];
  return <LinearGradient colors={gradient.colors} start={{ x: 0.05, y: 0.05 }} end={{ x: 0.95, y: 0.95 }}
    style={[styles.cover, { width: size, height: size, borderRadius: radius }]}>
    <View style={[styles.ring, { width: size * 0.75, height: size * 0.75, borderRadius: size }]} />
    <View style={[styles.ring, { width: size * 0.57, height: size * 0.57, borderRadius: size }]} />
    <Icon name={gradient.icon} size={Math.max(18, size * 0.28)} color="#FFF8FF" />
  </LinearGradient>;
}

const styles = StyleSheet.create({
  cover: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', borderColor: '#FFF8FF50', borderWidth: StyleSheet.hairlineWidth },
});
