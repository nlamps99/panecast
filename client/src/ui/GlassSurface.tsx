import type { ComponentType, ReactNode } from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';

type NativeGlassProps = {
  style?: StyleProp<ViewStyle>;
  glassEffectStyle?: 'clear' | 'regular' | 'none';
  colorScheme?: 'auto' | 'light' | 'dark';
  isInteractive?: boolean;
  tintColor?: string;
  testID?: string;
  children?: ReactNode;
};

let cachedGlass: ComponentType<NativeGlassProps> | null | undefined;

function resolveNativeGlass(): ComponentType<NativeGlassProps> | null {
  if (cachedGlass !== undefined) return cachedGlass;
  if (Platform.OS !== 'ios' || (typeof process !== 'undefined' && process.env?.JEST_WORKER_ID !== undefined)) {
    cachedGlass = null;
    return null;
  }
  try {
    // Loaded lazily so Jest harnesses and non-iOS platforms need no native module mock.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-glass-effect') as {
      GlassView?: ComponentType<NativeGlassProps>;
      isLiquidGlassAvailable?: () => boolean;
    };
    cachedGlass = typeof mod.isLiquidGlassAvailable === 'function' && mod.isLiquidGlassAvailable() && mod.GlassView
      ? mod.GlassView
      : null;
  } catch {
    cachedGlass = null;
  }
  return cachedGlass;
}

const NativeGlass = resolveNativeGlass();

export function GlassSurface({
  style,
  fallbackStyle,
  glassStyle = 'regular',
  interactive = false,
  tintColor,
  testID,
  children,
}: {
  style?: StyleProp<ViewStyle>;
  /** Applied when Liquid Glass is unavailable (older iOS, Android, web, tests). */
  fallbackStyle?: StyleProp<ViewStyle>;
  glassStyle?: 'clear' | 'regular';
  interactive?: boolean;
  tintColor?: string;
  testID?: string;
  children?: ReactNode;
}) {
  if (NativeGlass) {
    return (
      <NativeGlass
        testID={testID}
        glassEffectStyle={glassStyle}
        colorScheme="dark"
        isInteractive={interactive}
        tintColor={tintColor}
        style={style}
      >
        {children}
      </NativeGlass>
    );
  }
  return (
    <View testID={testID} style={[style, fallbackStyle]}>
      {children}
    </View>
  );
}
