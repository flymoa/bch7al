// A short message that rises from the bottom, e.g. after saving a trip (inverse surface).
import { useEffect, useRef, useState } from 'react';
import { Animated, Text } from 'react-native';
import { useReducedMotion } from '@/components/motion';
import { Icon } from '@/components/icon';
import { bubble, colors, motion, sheet, spring, text } from '@/theme';
import { space } from '@/tokens';

type Listener = (msg: string) => void;
const listeners = new Set<Listener>();
let pending: string | null = null;

export function showToast(msg: string) {
  if (listeners.size === 0) pending = msg;
  listeners.forEach((l) => l(msg));
}

export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);
  const v = useRef(new Animated.Value(0)).current;
  const reduce = useReducedMotion();
  const reduceRef = useRef(reduce);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = useRef(false);
  useEffect(() => {
    reduceRef.current = reduce;
    if (reduce) {
      v.stopAnimation();
      v.setValue(active.current ? 1 : 0);
      if (!active.current) setMsg(null);
    }
  }, [reduce, v]);

  useEffect(() => {
    const l: Listener = (m) => {
      if (hideTimer.current !== null) clearTimeout(hideTimer.current);
      v.stopAnimation();
      active.current = true;
      setMsg(m);
      if (reduceRef.current) v.setValue(1);
      else {
        v.setValue(0);
        Animated.spring(v, { toValue: 1, useNativeDriver: true, ...spring(motion.spatial.default) }).start();
      }
      hideTimer.current = setTimeout(() => {
        hideTimer.current = null;
        active.current = false;
        if (reduceRef.current) { v.setValue(0); setMsg(null); }
        else Animated.timing(v, { toValue: 0, duration: motion.fadeMs, useNativeDriver: true }).start(({ finished }) => { if (finished) setMsg(null); });
      }, 1800);
    };
    listeners.add(l);
    if (pending) { const m = pending; pending = null; l(m); }
    return () => {
      listeners.delete(l);
      if (hideTimer.current !== null) clearTimeout(hideTimer.current);
      v.stopAnimation();
    };
  }, [v]);
  if (!msg) return null;
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={[st.toast, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }] }]}
    >
      <Icon name="check" color={colors.inverseOnSurface} weight="bold" />
      <Text style={st.text}>{msg}</Text>
    </Animated.View>
  );
}

const st = sheet(() => ({
  toast: { position: 'absolute', left: space.xl, right: space.xl, bottom: 112, backgroundColor: colors.inverseSurface, ...bubble('sm'), paddingHorizontal: space.lg, paddingVertical: space.md, flexDirection: 'row', alignItems: 'center', gap: space.md, elevation: 10 },
  text: { flex: 1, ...text('label'), color: colors.inverseOnSurface },
}));
