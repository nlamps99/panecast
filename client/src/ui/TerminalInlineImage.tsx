import { memo, useEffect, useState, type ComponentType } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';

import { loadRemoteImage, peekCachedImage, type LoadedRemoteImage } from '../session/imageLoader';
import { formatSize } from '../session/sharedFiles';
import { describeError } from '../session/terminalSession';
import { useTerminalImages } from './terminalImageContext';
import { colors, fonts } from './theme';

type AsyncOutcome = {
  token: string;
  loaded?: LoadedRemoteImage;
  error?: string;
};

export type TerminalInlineImageProps = {
  slotKey: string;
  path?: string;
  uri?: string;
  label: string;
  mimeType?: string;
  widthPx: number;
  heightPx: number;
  /** True for inline preview cards attached below a printed image path or agent turn; false for Kitty/cmux grid placements. */
  framed?: boolean;
  reloadCount?: number;
};

const NativeImage = (Image ?? View) as unknown as ComponentType<{
  source?: { uri: string };
  resizeMode?: 'contain' | 'cover';
  style?: unknown;
  testID?: string;
  onError?: () => void;
}>;
const Spinner = (ActivityIndicator ?? (() => null)) as unknown as ComponentType<{ size?: 'small' | 'large'; color?: string }>;

/**
 * Draws a raster image inline inside `TerminalView`'s fixed-row-height list.
 * Touch handling lives on the host `FlatList` rows covering this slot so UIKit
 * receives taps across the entire multi-row height even when `overflow: visible`
 * spans several fixed-height rows.
 */
export const TerminalInlineImage = memo(function TerminalInlineImage({
  slotKey,
  path,
  uri,
  label,
  mimeType,
  widthPx,
  heightPx,
  framed = false,
  reloadCount = 0,
}: TerminalInlineImageProps) {
  const ctx = useTerminalImages();
  const [outcome, setOutcome] = useState<AsyncOutcome | null>(null);
  const [decodeFailedUri, setDecodeFailedUri] = useState<string | null>(null);

  const direct: LoadedRemoteImage | null = uri
    ? { uri, name: label, size: 0, mimeType: mimeType ?? 'image/png' }
    : path && ctx && reloadCount === 0
    ? peekCachedImage(ctx.channel, ctx.target, path, { shared: ctx.shared, fallbackSurfaceId: ctx.fallbackSurfaceId })
    : null;
  const hasDirect = Boolean(direct);

  const token = `${slotKey}:${path ?? uri ?? ''}:${ctx?.target?.workspaceId ?? ''}:${ctx?.fallbackSurfaceId ?? ''}:${ctx?.shared ?? false}:${reloadCount}`;
  const current = outcome?.token === token ? outcome : null;
  const loaded = direct ?? current?.loaded ?? null;
  const error = decodeFailedUri && decodeFailedUri === loaded?.uri
    ? '点按全屏查看或取回'
    : current?.error ?? (!loaded && ctx && !ctx.connected ? '连接电脑后加载图片' : null);
  const loading = Boolean(!loaded && !error && path && ctx?.connected);

  useEffect(() => {
    if (hasDirect || !path || !ctx || !ctx.connected) return;
    let cancelled = false;
    loadRemoteImage(ctx.channel, ctx.target, path, {
      shared: ctx.shared,
      fallbackSurfaceId: ctx.fallbackSurfaceId,
      force: reloadCount > 0,
    })
      .then((res) => {
        if (!cancelled) {
          setDecodeFailedUri(null);
          setOutcome({ token, loaded: res });
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) setOutcome({ token, error: describeError(failure) });
      });
    return () => {
      cancelled = true;
    };
  }, [hasDirect, path, ctx, reloadCount, token]);

  if (!ctx && !uri) return null;

  if (loading) {
    return (
      <View
        testID={`terminal-inline-image-loading-${label}`}
        style={[framed ? styles.card : styles.gridStage, { width: widthPx, height: heightPx }, styles.center]}
      >
        <Spinner size="small" color={colors.green} />
        <Text style={styles.statusText} numberOfLines={1}>{label}</Text>
      </View>
    );
  }

  if (error || !loaded) {
    return (
      <View
        testID={`terminal-inline-image-error-${label}`}
        style={[framed ? styles.card : styles.gridErrorBox, { width: widthPx, height: Math.max(24, heightPx) }, styles.center]}
      >
        <View style={styles.errorRow}>
          <Text style={styles.badge}>IMG</Text>
          <Text style={styles.statusText} numberOfLines={1}>{label}{error ? ` · ${error}` : ''}</Text>
          <Text style={styles.retryLabel}>点按查看</Text>
        </View>
      </View>
    );
  }

  if (!framed) {
    return (
      <View
        testID={`terminal-inline-image-${label}`}
        style={[styles.gridStage, { width: widthPx, height: heightPx }]}
      >
        <NativeImage
          testID={`terminal-inline-img-${label}`}
          source={{ uri: loaded.uri }}
          resizeMode="contain"
          style={{ width: widthPx, height: heightPx }}
          onError={() => setDecodeFailedUri(loaded.uri)}
        />
      </View>
    );
  }

  const captionHeight = heightPx >= 72 ? 22 : 0;
  const imageHeight = Math.max(24, heightPx - captionHeight);
  return (
    <View
      testID={`terminal-inline-image-${label}`}
      style={[styles.card, { width: widthPx, height: heightPx }]}
    >
      <NativeImage
        testID={`terminal-inline-img-${label}`}
        source={{ uri: loaded.uri }}
        resizeMode="contain"
        style={[styles.cardImage, { width: widthPx, height: imageHeight }]}
        onError={() => setDecodeFailedUri(loaded.uri)}
      />
      {captionHeight > 0 ? (
        <View style={[styles.captionRow, { height: captionHeight }]}>
          <Text style={styles.captionName} numberOfLines={1}>{loaded.name || label}</Text>
          {loaded.size > 0 ? <Text style={styles.captionMeta}>{formatSize(loaded.size)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  gridStage: {
    overflow: 'hidden',
    borderRadius: 4,
  },
  gridErrorBox: {
    borderRadius: 6,
    backgroundColor: colors.surfaceSunken,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    paddingHorizontal: 10,
  },
  card: {
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: colors.surfaceSunken,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  cardImage: {
    backgroundColor: colors.canvas,
  },
  center: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
  },
  badge: {
    color: colors.magenta,
    fontSize: 10,
    fontWeight: '700',
    fontFamily: fonts.mono,
  },
  statusText: {
    flexShrink: 1,
    color: colors.muted,
    fontSize: 11,
    fontFamily: fonts.mono,
  },
  retryLabel: {
    color: colors.blue,
    fontSize: 11,
    fontWeight: '600',
  },
  captionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 8,
    backgroundColor: colors.surface,
  },
  captionName: {
    flex: 1,
    color: colors.inkDim,
    fontSize: 10,
    fontFamily: fonts.mono,
  },
  captionMeta: {
    color: colors.muted,
    fontSize: 10,
    fontFamily: fonts.mono,
  },
});
