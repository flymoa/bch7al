// Date picker as a bottom sheet: same sheet, bulle and colours as the rest of the app.
// Tap a day to pick it and close. Days after `max` (default: today) are greyed out.
import { useState } from 'react';
import { Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReducedMotion } from '@/components/motion';
import { IconButton, Button } from '@/components/ui';
import { addDays, longDate, monthGrid, monthLabel, shiftMonth, todayIso } from '@/format';
import { bubble, colors, floatShadow, sheet, text } from '@/theme';
import { radius, size, space } from '@/tokens';

const WEEKDAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];

type Props = { value: string; max?: string; onClose: () => void; onPick: (iso: string) => void };

/** Mounted only while open, so it always starts on the month of the current date. */
export function DateSheet({ visible, ...props }: Props & { visible: boolean }) {
  return visible ? <Sheet {...props} /> : null;
}

function Sheet({ value, max = todayIso(), onClose, onPick }: Props) {
  const insets = useSafeAreaInsets();
  const reduce = useReducedMotion();
  const [month, setMonth] = useState(value.slice(0, 7));
  const today = todayIso();
  const maxMonth = max.slice(0, 7);
  const pick = (iso: string) => { onPick(iso); onClose(); };

  return (
    <Modal visible transparent animationType={reduce ? 'none' : 'fade'} onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={st.scrim} onPress={onClose} accessibilityLabel="Fermer" />
      <View style={[st.sheet, { paddingBottom: space.xxl + insets.bottom }]}>
        <View style={st.grabber} />
        <Text style={st.title}>Date du ticket</Text>
        <Text style={st.meta}>{longDate(value)}</Text>

        <View style={st.head}>
          <IconButton icon="back" label="Mois précédent" tone="surface" onPress={() => setMonth(shiftMonth(month, -1))} />
          <Text style={st.month} accessibilityLiveRegion="polite">{monthLabel(month)}</Text>
          <IconButton icon="next" label="Mois suivant" tone="surface" disabled={month >= maxMonth} onPress={() => setMonth(shiftMonth(month, 1))} />
        </View>

        <View style={st.week}>
          {WEEKDAYS.map((d, i) => <Text key={i} style={st.weekday}>{d}</Text>)}
        </View>
        {monthGrid(month).map((week, wi) => (
          <View key={wi} style={st.week}>
            {week.map((iso, di) => {
              if (!iso) return <View key={di} style={st.cell} />;
              const on = iso === value;
              const off = iso > max;
              return (
                <View key={di} style={st.cell}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={longDate(iso)}
                    accessibilityState={{ selected: on, disabled: off }}
                    disabled={off}
                    onPress={() => pick(iso)}
                    style={({ pressed }) => [st.day, iso === today && !on && st.dayToday, on && st.dayOn, pressed && !on && st.dayPressed, off && st.dayOff]}
                  >
                    <Text style={[st.dayText, on && st.dayTextOn, iso === today && !on && st.dayTextToday]}>{Number(iso.slice(8))}</Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        ))}

        <View style={st.actions}>
          <Button compact kind="tonal" label="Aujourd'hui" disabled={value === today} onPress={() => pick(today)} />
          <Button compact kind="tonal" label="Hier" disabled={value === addDays(today, -1)} onPress={() => pick(addDays(today, -1))} />
        </View>
      </View>
    </Modal>
  );
}

const CELL = size.touch;

const st = sheet(() => ({
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.scrim },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: colors.surface, borderTopLeftRadius: radius.hero, borderTopRightRadius: radius.hero, paddingHorizontal: space.lg, paddingTop: space.md, ...floatShadow('sheet') },
  grabber: { alignSelf: 'center', width: 32, height: 4, borderRadius: radius.pill, backgroundColor: colors.line, marginBottom: space.md },
  title: { ...text('titleLg'), color: colors.ink, paddingHorizontal: space.sm },
  meta: { ...text('caption'), color: colors.muted, paddingHorizontal: space.sm, paddingBottom: space.md },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: space.sm },
  month: { ...text('title'), color: colors.ink },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', ...text('overline'), color: colors.muted, paddingVertical: space.sm },
  cell: { flex: 1, height: CELL, alignItems: 'center', justifyContent: 'center' },
  day: { width: CELL - 4, height: CELL - 4, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  dayOn: { backgroundColor: colors.primary, ...bubble('sm') },
  dayToday: { borderWidth: 1.5, borderColor: colors.primary },
  dayPressed: { backgroundColor: colors.pressed },
  dayOff: { opacity: 0.35 },
  dayText: { ...text('body'), color: colors.ink, fontVariant: ['tabular-nums'] },
  dayTextOn: { color: colors.onPrimary, fontFamily: text('label').fontFamily },
  dayTextToday: { color: colors.primary },
  actions: { flexDirection: 'row', gap: space.sm, paddingTop: space.lg },
}));
