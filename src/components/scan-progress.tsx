import { Image, Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Mark } from '@/components/brand';
import { IconButton, t } from '@/components/ui';
import { useReducedMotion } from '@/components/motion';
import { colors, currentScheme, sheet, text, useTheme } from '@/theme';
import { brand, radius, referenceAccent, referencePalette, scanArtSize, size, space } from '@/tokens';

export type ScanStage = 'preparation' | 'lecture' | 'verification';

const stages = {
  preparation: { label: 'Préparation de la photo…', step: 1 },
  lecture: { label: 'Extraction des articles…', step: 2 },
  verification: { label: 'Vérification des articles…', step: 3 },
} as const;

export function ScanProgress({ visible, stage, onCancel }: { visible: boolean; stage: ScanStage; onCancel: () => void }) {
  const { scheme } = useTheme();
  const reduce = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const artSize = Math.min(scanArtSize, width - size.screen * 2, height * 0.42);
  const current = stages[stage];

  return (
    <Modal visible={visible} animationType={reduce ? 'none' : 'fade'} onRequestClose={onCancel} statusBarTranslucent navigationBarTranslucent>
      <SafeAreaView style={st.screen} accessibilityViewIsModal>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
        <View style={st.header}>
          <IconButton icon="close" label="Annuler le scan" tone="surface" onPress={onCancel} />
          <Mark size={size.lead} fill={colors.action} stroke={brand.white} />
          <Text style={st.brand}>bch7al?</Text>
        </View>
        <ScrollView contentContainerStyle={st.content}>
          <Image source={require('../../assets/scan-waiting.png')} style={{ width: artSize, height: artSize }} resizeMode="contain" accessible={false} />
          <View style={st.copy}>
            <Text accessibilityRole="header" style={st.title}>Lecture du ticket en cours…</Text>
            <Text style={st.subtitle}>Analyse des prix par l’IA</Text>
            <Text style={st.meta}>Kanchoufo tamanat… Sber chwiya</Text>
          </View>
          <View style={st.progress} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 3, now: current.step, text: current.label }}>
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id="scanProgress" x1="0%" y1="0%" x2="100%" y2="0%">
                  <Stop offset="0%" stopColor={referenceAccent.scanBlue} />
                  <Stop offset="100%" stopColor={referenceAccent.scanCyan} />
                </LinearGradient>
              </Defs>
              <Rect width={`${current.step / 3 * 100}%`} height="100%" rx={space.xs} fill="url(#scanProgress)" />
            </Svg>
          </View>
          <Text accessibilityLiveRegion="polite" style={st.meta}>{current.label}</Text>
          <View style={st.tip}>
            <Text style={t.body}><Text style={t.name}>💡 Astuce</Text>{' · Garde le ticket bien à plat et sous une bonne lumière pour accélérer la lecture.'}</Text>
          </View>
        </ScrollView>
        <View style={st.footer}>
          <Pressable accessibilityRole="button" onPress={onCancel} style={({ pressed }) => [st.cancel, pressed && st.cancelPressed]}>
            <Text style={st.cancelText}>Annuler le scan</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const st = sheet(() => {
  const palette = referencePalette[currentScheme()];
  return {
    screen: { flex: 1, backgroundColor: palette.scanBackground },
    header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: size.screen, paddingVertical: space.sm, gap: space.md },
    brand: { ...text('titleLg'), color: colors.ink },
    content: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: space.sm, paddingHorizontal: size.screen, paddingVertical: space.md },
    copy: { gap: space.xs, marginBottom: space.md },
    title: { ...text('titleLg'), color: colors.ink, textAlign: 'center' },
    subtitle: { ...text('body'), color: colors.muted, textAlign: 'center' },
    meta: { ...text('bodySm'), color: colors.muted, textAlign: 'center' },
    progress: { height: space.sm, alignSelf: 'stretch', borderRadius: radius.pill, overflow: 'hidden', backgroundColor: palette.scanTrack },
    tip: { alignSelf: 'stretch', marginTop: space.lg, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: palette.scanTip },
    cancel: { minHeight: size.touch, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: palette.cancelBorder, backgroundColor: palette.cancelSurface },
    cancelText: { ...text('label'), color: palette.cancelInk },
    cancelPressed: { opacity: 0.75 },
    footer: { paddingHorizontal: size.screen, paddingVertical: space.sm, borderTopWidth: 1, borderTopColor: colors.line },
  };
});
