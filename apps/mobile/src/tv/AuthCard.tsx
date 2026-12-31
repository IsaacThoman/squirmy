import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { BrandMark } from '../BrandMark';
import { Backdrop } from './Page';
import { colors, type } from './theme';

/** A centred card over the backdrop, as the system's sign-in screens are. */
export function AuthCard({ title, message, compact, children }: { title: string; message: string; compact?: boolean; children: ReactNode }) {
  return <View style={styles.page}>
    <Backdrop />
    <ScrollView contentContainerStyle={styles.cardContainer} showsVerticalScrollIndicator={false}>
      <View style={styles.card}>
        <BrandMark size={compact ? 80 : 120} />
        <Text accessibilityRole="header" style={[styles.title, compact && styles.compactGap]}>{title}</Text>
        <Text style={styles.message}>{message}</Text>
        <View style={[styles.fields, compact && styles.compactGap]}>{children}</View>
      </View>
    </ScrollView>
  </View>;
}

export function Note({ text, error }: { text: string | null | undefined; error?: boolean }) {
  if (!text) return null;
  return <Text style={[styles.note, error && styles.error]}>{text}</Text>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  cardContainer: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 48 },
  card: { width: 1000, alignItems: 'center' },
  title: { ...type.title1, marginTop: 36, textAlign: 'center' },
  message: { ...type.body, color: colors.secondary, textAlign: 'center', marginTop: 14, maxWidth: 900 },
  fields: { alignSelf: 'stretch', marginTop: 56, gap: 22 },
  compactGap: { marginTop: 16 },
  note: { ...type.caption, color: colors.secondary, textAlign: 'center', marginTop: 4 },
  error: { color: colors.danger },
});
