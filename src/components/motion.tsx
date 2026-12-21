// Shared motion follows the Android/iOS accessibility preference in real time.
// A single subscription at the app root avoids one native listener per control.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, type StyleProp, type ViewStyle } from 'react-native';
import { motion, spring } from '@/theme';

/** null means the initial native preference is not yet known. */
export const MotionContext = createContext<boolean | null>(null);
export const useMotionPreference = () => useContext(MotionContext);
export const useReducedMotion = () => useMotionPreference() !== false;

export function useSystemMotionPreference() {
  const [reduce, setReduce] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    let eventSeen = false;
    // Never block launch on a missing native response; prefer no motion on failure.
    const timeout = setTimeout(() => { if (alive && !eventSeen) setReduce(true); }, 500);
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (value) => {
      eventSeen = true;
      clearTimeout(timeout);
      if (alive) setReduce(value);
    });
    Promise.resolve(AccessibilityInfo.isReduceMotionEnabled?.() ?? true).then((value) => {
      clearTimeout(timeout);
      if (alive && !eventSeen) setReduce(value);
    }).catch(() => {
      clearTimeout(timeout);
      if (alive && !eventSeen) setReduce(true);
    });
    return () => { alive = false; clearTimeout(timeout); sub?.remove(); };
  }, []);
  return reduce;
}

/** Fades in with a short rise. A running animation stops immediately on reduce-motion. */
export function FadeIn({ children, index = 0, style }: { children: ReactNode; index?: number; style?: StyleProp<ViewStyle> }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) { v.setValue(1); return; }
    const animation = Animated.timing(v, { toValue: 1, duration: motion.fadeMs, delay: Math.min(index, 6) * motion.stagger, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [v, index, reduce]);
  return (
    <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

/** Consistent press feedback: a fast spatial spring, no overshoot. */
export function usePressScale(to = 0.96) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduce) { v.stopAnimation(); v.setValue(1); }
    return () => v.stopAnimation();
  }, [v, reduce]);
  const go = (val: number) => {
    if (reduce) return;
    Animated.spring(v, { toValue: val, useNativeDriver: true, ...spring(motion.spatial.fast) }).start();
  };
  return { reduce, style: { transform: [{ scale: v }] }, onPressIn: () => go(to), onPressOut: () => go(1) };
}

/** Pops in on the default spatial spring (new basket line, verdict reveal). */
export function Pop({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(reduce ? 1 : 0)).current;
  useEffect(() => {
    if (reduce) { v.setValue(1); return; }
    const animation = Animated.spring(v, { toValue: 1, useNativeDriver: true, ...spring(motion.spatial.default) });
    animation.start();
    return () => animation.stop();
  }, [v, reduce]);
  return <Animated.View style={[style, { opacity: v, transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }] }]}>{children}</Animated.View>;
}
