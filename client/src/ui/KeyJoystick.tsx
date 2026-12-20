import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';

import { Keys, withModifiers, type Key } from '../protocol/keys';
import type { TerminalSession } from '../session/terminalSession';
import { colors, fonts } from './theme';

export type JoystickDirection = 'left' | 'right' | 'up' | 'down';

export const JOYSTICK_STEP_X = 14;
export const JOYSTICK_STEP_Y = 18;
export const JOYSTICK_EDGE_THRESHOLD = 24;
const EDGE_REPEAT_MS = 95;
const MAX_NUB_OFFSET = 10;

/**
 * Pure step delta calculator for dragging a finger across the cursor trackpad.
 * Returns discrete steps emitted when crossing grid multiples of `stepPx`.
 */
export function joystickAxisSteps(previousSlot: number, offsetPx: number, stepPx: number): { nextSlot: number; count: number; sign: -1 | 0 | 1 } {
  const nextSlot = offsetPx >= 0 ? Math.floor(offsetPx / stepPx) : Math.ceil(offsetPx / stepPx);
  const diff = nextSlot - previousSlot;
  if (diff === 0) return { nextSlot: previousSlot, count: 0, sign: 0 };
  return {
    nextSlot,
    count: Math.min(8, Math.abs(diff)),
    sign: diff > 0 ? 1 : -1,
  };
}

/** Dominant direction when holding the thumb at the outer edge of the joystick pill. */
export function joystickEdgeDirection(dx: number, dy: number, threshold = JOYSTICK_EDGE_THRESHOLD): JoystickDirection | null {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < threshold && ay < threshold) return null;
  if (ax >= ay) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

export function keyForDirection(direction: JoystickDirection, withCtrl = false): Key {
  const base = direction === 'left' ? Keys.left : direction === 'right' ? Keys.right : direction === 'up' ? Keys.up : Keys.down;
  return withCtrl ? withModifiers(base, ['ctrl']) : base;
}

const DIRECTION_GLYPH: Record<JoystickDirection, string> = {
  left: '←',
  right: '→',
  up: '↑',
  down: '↓',
};

function tickHaptic(): void {
  if (Platform.OS === 'web') return;
  const done =
    Platform.OS === 'android'
      ? Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Keyboard_Tap)
      : Haptics.selectionAsync();
  done.catch(() => {});
}

/**
 * Compact thumb cursor joystick / trackpad on the right end of KeyBar:
 * - Drag left/right/up/down to emit proportional arrow keys
 * - Hold at the edge to smoothly repeat without lifting your thumb
 * - Combines with sticky `Ctrl` for word-by-word cursor jumps
 */
export function KeyJoystick({
  session,
  ctrlOn,
  onConsumeCtrl,
  haptics,
  disabled = false,
}: {
  session: TerminalSession;
  ctrlOn: boolean;
  onConsumeCtrl: () => void;
  haptics: boolean;
  disabled?: boolean;
}) {
  const [activeDir, setActiveDir] = useState<JoystickDirection | null>(null);
  const [nub, setNub] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const gestureRef = useRef({
    originX: 0,
    originY: 0,
    gestureCtrl: false,
    usedCtrl: false,
    slotX: 0,
    slotY: 0,
    edgeDir: null as JoystickDirection | null,
    timer: null as ReturnType<typeof setInterval> | null,
  });

  const liveRef = useRef({ session, haptics, disabled });
  useEffect(() => {
    liveRef.current = { session, haptics, disabled };
  }, [session, haptics, disabled]);

  const stopEdgeTimer = () => {
    if (gestureRef.current.timer) {
      clearInterval(gestureRef.current.timer);
      gestureRef.current.timer = null;
    }
    gestureRef.current.edgeDir = null;
  };

  useEffect(() => () => {
    if (gestureRef.current.timer) clearInterval(gestureRef.current.timer);
  }, []);

  const emitDirection = (dir: JoystickDirection, count = 1) => {
    if (disabled) return;
    const key = keyForDirection(dir, gestureRef.current.gestureCtrl);
    for (let i = 0; i < count; i++) session.sendKey(key);
    if (gestureRef.current.gestureCtrl) gestureRef.current.usedCtrl = true;
    if (haptics) tickHaptic();
    setActiveDir(dir);
  };

  const handleGrant = (event: GestureResponderEvent) => {
    stopEdgeTimer();
    gestureRef.current.originX = event.nativeEvent.pageX;
    gestureRef.current.originY = event.nativeEvent.pageY;
    gestureRef.current.gestureCtrl = ctrlOn;
    gestureRef.current.usedCtrl = false;
    gestureRef.current.slotX = 0;
    gestureRef.current.slotY = 0;
    setNub({ x: 0, y: 0 });
    setActiveDir(null);
  };

  const handleMove = (event: GestureResponderEvent) => {
    if (disabled) return;
    const current = gestureRef.current;
    const dx = event.nativeEvent.pageX - current.originX;
    const dy = event.nativeEvent.pageY - current.originY;
    const clampedX = Math.max(-MAX_NUB_OFFSET, Math.min(MAX_NUB_OFFSET, dx * 0.35));
    const clampedY = Math.max(-6, Math.min(6, dy * 0.25));
    setNub({ x: clampedX, y: clampedY });

    const xStep = joystickAxisSteps(current.slotX, dx, JOYSTICK_STEP_X);
    if (xStep.count > 0) {
      current.slotX = xStep.nextSlot;
      emitDirection(xStep.sign > 0 ? 'right' : 'left', xStep.count);
    }
    const yStep = joystickAxisSteps(current.slotY, dy, JOYSTICK_STEP_Y);
    if (yStep.count > 0) {
      current.slotY = yStep.nextSlot;
      emitDirection(yStep.sign > 0 ? 'down' : 'up', yStep.count);
    }

    const edge = joystickEdgeDirection(dx, dy);
    if (edge !== current.edgeDir) {
      stopEdgeTimer();
      current.edgeDir = edge;
      if (edge) {
        current.timer = setInterval(() => {
          const live = liveRef.current;
          const g = gestureRef.current;
          if (live.disabled || !g.edgeDir || !live.session.isConnected) return;
          if (live.session.pendingInput <= 1) {
            live.session.sendKey(keyForDirection(g.edgeDir, g.gestureCtrl));
            if (g.gestureCtrl) g.usedCtrl = true;
            if (live.haptics) tickHaptic();
          }
        }, EDGE_REPEAT_MS);
      }
    }
  };

  const handleEnd = () => {
    stopEdgeTimer();
    if (gestureRef.current.usedCtrl) onConsumeCtrl();
    setNub({ x: 0, y: 0 });
    setActiveDir(null);
  };

  const active = activeDir !== null;
  return (
    <View
      onStartShouldSetResponder={() => !disabled}
      onMoveShouldSetResponder={() => !disabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={handleGrant}
      onResponderMove={handleMove}
      onResponderRelease={handleEnd}
      onResponderTerminate={handleEnd}
      style={[styles.track, active && styles.trackActive, ctrlOn && styles.trackCtrl, disabled && styles.disabled]}
      accessibilityRole="adjustable"
      accessibilityLabel="光标触控摇杆，按住上下左右滑动移动光标"
      testID="key-joystick"
    >
      <View style={[styles.nub, { transform: [{ translateX: nub.x }, { translateY: nub.y }] }]}>
        <Text style={[styles.glyph, active && styles.glyphActive]}>
          {activeDir ? DIRECTION_GLYPH[activeDir] : '✢'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    width: 44,
    height: 34,
    borderRadius: 8,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  trackActive: {
    borderColor: colors.green,
    backgroundColor: colors.surface,
  },
  trackCtrl: {
    borderColor: colors.green,
  },
  disabled: {
    opacity: 0.45,
  },
  nub: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyph: {
    color: colors.inkDim,
    fontFamily: fonts.mono,
    fontSize: 14,
    fontWeight: '700',
  },
  glyphActive: {
    color: colors.green,
  },
});
