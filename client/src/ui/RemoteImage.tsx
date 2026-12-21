import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pullData, pullLink } from '../platform/pullFile';
import { loadRemoteImage, loadSurfaceSnapshot, peekCachedImage, type LoadedRemoteImage } from '../session/imageLoader';
import { formatSize } from '../session/sharedFiles';
import type { AgentImage } from '../session/sourceStore';
import type { SurfaceInfo } from '../session/surfaces';
import { describeError, type RpcChannel, type SurfaceTarget } from '../session/terminalSession';
import { extractMessageImages, isImagePath, type ExtractedImage } from '../terminal/imagePaths';
import { Icon } from './Icon';
import { MarkdownLite } from './MarkdownLite';
import { TerminalImageContext, useTerminalImages, type TerminalImageContextValue } from './terminalImageContext';
import { colors, fonts } from './theme';

export { TerminalImageContext, useTerminalImages, type TerminalImageContextValue };

/** Renders any images attached to or referenced in a conversation message. */
export const ConversationImages = memo(function ConversationImages({
  text,
  images,
}: {
  text: string;
  images?: readonly AgentImage[];
}) {
  const ctx = useTerminalImages();
  if (!ctx) return null;
  const extracted = extractMessageImages(text, images);
  if (!extracted.length) return null;
  return (
    <View style={styles.list}>
      {extracted.map((item) => (
        <InlineConversationImage key={item.key} item={item} ctx={ctx} />
      ))}
    </View>
  );
});

type AsyncImageOutcome = {
  token: string;
  loaded?: LoadedRemoteImage;
  error?: string;
};

const InlineConversationImage = memo(function InlineConversationImage({
  item,
  ctx,
}: {
  item: ExtractedImage;
  ctx: TerminalImageContextValue;
}) {
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<AsyncImageOutcome | null>(null);
  const [measured, setMeasured] = useState<{ uri: string; aspect: number } | null>(null);
  const [decodeFailedUri, setDecodeFailedUri] = useState<string | null>(null);

  const direct: LoadedRemoteImage | null = item.uri
    ? { uri: item.uri, name: item.label, size: 0, mimeType: item.mimeType ?? 'image/png' }
    : item.path && attempt === 0
    ? peekCachedImage(ctx.channel, ctx.target, item.path, { shared: ctx.shared, fallbackSurfaceId: ctx.fallbackSurfaceId })
    : null;
  const hasDirect = Boolean(direct);

  const token = `${item.key}:${ctx.target?.workspaceId ?? ''}:${ctx.fallbackSurfaceId ?? ''}:${ctx.shared}:${attempt}`;
  const current = outcome?.token === token ? outcome : null;
  const loaded = direct ?? current?.loaded ?? null;
  const error = decodeFailedUri && decodeFailedUri === loaded?.uri
    ? '图片格式暂不支持直接预览，点按重试或从文件列表取回'
    : current?.error ?? (!loaded && !ctx.connected ? '连接电脑后加载图片' : null);
  const loading = !loaded && !error && Boolean(item.path) && ctx.connected;

  useEffect(() => {
    if (hasDirect || !item.path || !ctx.connected) return;
    let cancelled = false;
    loadRemoteImage(ctx.channel, ctx.target, item.path, {
      shared: ctx.shared,
      fallbackSurfaceId: ctx.fallbackSurfaceId,
      force: attempt > 0,
    })
      .then((res) => {
        if (!cancelled) setOutcome({ token, loaded: res });
      })
      .catch((failure: unknown) => {
        if (!cancelled) setOutcome({ token, error: describeError(failure) });
      });
    return () => {
      cancelled = true;
    };
  }, [hasDirect, item.path, ctx.channel, ctx.target, ctx.shared, ctx.fallbackSurfaceId, ctx.connected, attempt, token]);

  const knownAspect = loaded?.width && loaded?.height && loaded.height > 0
    ? loaded.width / loaded.height
    : measured && loaded?.uri && measured.uri === loaded.uri
    ? measured.aspect
    : null;

  useEffect(() => {
    const uri = loaded?.uri;
    if (!uri || (loaded?.width && loaded?.height && loaded.height > 0) || typeof Image?.getSize !== 'function') return;
    let cancelled = false;
    Image.getSize(
      uri,
      (w, h) => { if (!cancelled && w > 0 && h > 0) setMeasured({ uri, aspect: w / h }); },
      () => {},
    );
    return () => { cancelled = true; };
  }, [loaded?.uri, loaded?.width, loaded?.height]);

  if (loading) {
    return (
      <View style={styles.placeholderCard} accessibilityLabel={`正在加载图片 ${item.label}`}>
        <ActivityIndicator size="small" color={colors.green} />
        <Text style={styles.placeholderText} numberOfLines={1}>{item.label}</Text>
      </View>
    );
  }

  if (error || !loaded) {
    return (
      <Pressable
        onPress={() => {
          setDecodeFailedUri(null);
          setAttempt((n) => n + 1);
        }}
        style={({ pressed }) => [styles.errorPill, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`重新加载图片 ${item.label}`}
      >
        <Text style={styles.errorBadge}>IMG</Text>
        <Text style={styles.errorText} numberOfLines={1}>{item.label}{error ? ` · ${error}` : ''}</Text>
        <Text style={styles.retryText}>重试</Text>
      </Pressable>
    );
  }

  const clampedAspect = knownAspect ? Math.max(0.6, Math.min(2.4, knownAspect)) : 1.5;
  return (
    <Pressable
      testID={`conversation-image-${item.label}`}
      onPress={() => {
        if (item.path) ctx.openPath(item.path, loaded.name || item.label);
        else ctx.openUri(loaded.uri, loaded.name || item.label);
      }}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
      accessibilityRole="imagebutton"
      accessibilityLabel={`查看图片 ${loaded.name || item.label}`}
    >
      <Image
        source={{ uri: loaded.uri }}
        resizeMode="contain"
        style={[styles.thumbnail, { aspectRatio: clampedAspect }]}
        onError={() => setDecodeFailedUri(loaded.uri)}
      />
      <View style={styles.captionRow}>
        <Text style={styles.captionName} numberOfLines={1}>{loaded.name || item.label}</Text>
        {loaded.size > 0 ? <Text style={styles.captionMeta}>{formatSize(loaded.size)}</Text> : null}
      </View>
    </Pressable>
  );
});

export type LightboxTarget =
  | { kind: 'path'; path: string; label: string }
  | { kind: 'uri'; uri: string; label: string }
  | { kind: 'snapshot'; label: string };

const DISMISS_FALLBACK_MS = 700;

/**
 * Full-screen image viewer on phones and tablets: supports pinch-to-zoom on
 * iOS, refreshing live cmux window snapshots, and saving/sharing the file
 * after dismissing the modal so UIKit never collides with an active Modal.
 */
export function ImageLightboxModal({
  request,
  channel,
  target,
  fallbackSurfaceId,
  windowId,
  shared,
  onClose,
}: {
  request: LightboxTarget | null;
  channel: RpcChannel;
  target: SurfaceTarget | null;
  fallbackSurfaceId: string | null;
  windowId: string | null;
  shared: boolean;
  onClose(): void;
}) {
  const insets = useSafeAreaInsets();
  const [closingForAction, setClosingForAction] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [outcome, setOutcome] = useState<AsyncImageOutcome | null>(null);
  const [decodeFailedUri, setDecodeFailedUri] = useState<string | null>(null);
  const afterClose = useRef<(() => void) | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  const flushClose = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    const task = afterClose.current;
    afterClose.current = null;
    setClosingForAction(false);
    if (task) {
      onClose();
      task();
    }
  }, [onClose]);

  const dismiss = useCallback((then?: () => void) => {
    if (!then) {
      setClosingForAction(false);
      onClose();
      return;
    }
    afterClose.current = then;
    setClosingForAction(true);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(flushClose, Platform.OS === 'ios' ? DISMISS_FALLBACK_MS : 50);
  }, [onClose, flushClose]);

  const requestKey = !request
    ? ''
    : request.kind === 'uri'
    ? `uri:${request.uri}`
    : request.kind === 'path'
    ? `path:${request.path}`
    : `snap:${target?.workspaceId ?? ''}:${target?.surfaceId ?? ''}`;
  const token = `${requestKey}:${reloadCount}`;

  const direct: LoadedRemoteImage | null = request?.kind === 'uri'
    ? { uri: request.uri, name: request.label, size: 0, mimeType: 'image/png' }
    : request?.kind === 'path' && reloadCount === 0
    ? peekCachedImage(channel, target, request.path, { shared, fallbackSurfaceId })
    : null;
  const hasDirect = Boolean(direct);

  const current = outcome?.token === token ? outcome : null;
  const loaded = direct ?? current?.loaded ?? null;
  const error = decodeFailedUri && decodeFailedUri === loaded?.uri
    ? '这台设备暂不支持直接解码该图片格式，可点右上角「取回 / 分享」用系统查看器打开'
    : current?.error ?? null;
  const loading = Boolean(request && !closingForAction && !loaded && !error);

  useEffect(() => {
    if (!request || closingForAction || hasDirect) return;
    let cancelled = false;
    const task = request.kind === 'snapshot'
      ? (target ? loadSurfaceSnapshot(channel, target, windowId) : Promise.reject(new Error('请先选择终端')))
      : request.kind === 'path'
      ? loadRemoteImage(channel, target, request.path, { shared, fallbackSurfaceId, force: reloadCount > 0 })
      : Promise.resolve(null);
    task
      .then((res) => {
        if (!cancelled && res) setOutcome({ token, loaded: res });
      })
      .catch((failure: unknown) => {
        if (!cancelled) setOutcome({ token, error: describeError(failure) });
      });
    return () => {
      cancelled = true;
    };
  }, [request, closingForAction, hasDirect, channel, target, fallbackSurfaceId, windowId, shared, reloadCount, token]);

  const shareOrSave = () => {
    if (!loaded) return;
    const picked = loaded;
    if (picked.file) {
      dismiss(() => {
        void pullData({ name: picked.file!.name, mime_type: picked.mimeType, data_base64: picked.file!.data_base64 }).catch(() => {});
      });
      return;
    }
    if (picked.link) {
      dismiss(() => {
        void pullLink(picked.link!).catch(() => {});
      });
    }
  };

  if (!request) return null;
  const visible = !closingForAction;
  const title = loaded?.name || request.label || '查看图片';
  const canShare = Boolean(loaded?.file || loaded?.link);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => dismiss()}
      onDismiss={flushClose}
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
    >
      <View style={[styles.modalRoot, { paddingTop: Math.max(insets.top, 12), paddingBottom: Math.max(insets.bottom, 12) }]}>
        <View style={[styles.modalHeader, { paddingLeft: insets.left + 14, paddingRight: insets.right + 14 }]}>
          <Pressable
            onPress={() => dismiss()}
            hitSlop={8}
            style={({ pressed }) => [styles.modalButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="关闭图片预览"
          >
            <Icon name="close" size={14} color={colors.ink} />
          </Pressable>
          <View style={styles.modalTitleBox}>
            <Text style={styles.modalTitle} numberOfLines={1}>{title}</Text>
            {loaded && (loaded.size > 0 || (loaded.width && loaded.height)) ? (
              <Text style={styles.modalSubtitle} numberOfLines={1}>
                {[loaded.width && loaded.height ? `${loaded.width}×${loaded.height}` : '', loaded.size > 0 ? formatSize(loaded.size) : ''].filter(Boolean).join(' · ')}
              </Text>
            ) : null}
          </View>
          {request.kind === 'snapshot' ? (
            <Pressable
              onPress={() => setReloadCount((n) => n + 1)}
              disabled={loading}
              style={({ pressed }) => [styles.actionPill, (pressed || loading) && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="刷新电脑画面"
            >
              <Text style={styles.actionPillText}>刷新</Text>
            </Pressable>
          ) : null}
          {canShare ? (
            <Pressable
              onPress={shareOrSave}
              style={({ pressed }) => [styles.actionPill, styles.actionPillPrimary, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="保存或分享图片"
            >
              <Text style={styles.actionPillPrimaryText}>取回 / 分享</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.modalStage}>
          {loading ? <ActivityIndicator size="large" color={colors.green} /> : null}
          {error ? (
            <View style={styles.modalErrorBox}>
              <Text style={styles.modalErrorText}>{error}</Text>
              <Pressable
                onPress={() => {
                  setDecodeFailedUri(null);
                  setReloadCount((n) => n + 1);
                }}
                style={styles.actionPill}
                accessibilityRole="button"
                accessibilityLabel="重试读取图片"
              >
                <Text style={styles.actionPillText}>重试</Text>
              </Pressable>
            </View>
          ) : loaded ? (
            <ScrollView
              style={styles.zoomScroll}
              contentContainerStyle={styles.zoomContent}
              maximumZoomScale={5}
              minimumZoomScale={1}
              centerContent
              showsHorizontalScrollIndicator={false}
              showsVerticalScrollIndicator={false}
            >
              <Image
                source={{ uri: loaded.uri }}
                resizeMode="contain"
                style={styles.fullImage}
                onError={() => setDecodeFailedUri(loaded.uri)}
              />
            </ScrollView>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

type SurfacePanelOutcome = {
  token: string;
  loaded?: LoadedRemoteImage;
  textBody?: { name: string; size: number; text: string };
  binaryNote?: { name: string; size: number };
  error?: string;
};

/**
 * Renders a non-terminal cmux surface (`filepreview` or `markdown`) directly
 * inside the terminal pane on mobile and desktop.
 */
export function CmuxSurfacePreview({
  surface,
  channel,
  target,
  fallbackSurfaceId,
  windowId,
  shared,
  connected,
  onOpenLightbox,
}: {
  surface: SurfaceInfo;
  channel: RpcChannel;
  target: SurfaceTarget;
  fallbackSurfaceId: string | null;
  windowId: string | null;
  shared: boolean;
  connected: boolean;
  onOpenLightbox(req: LightboxTarget): void;
}) {
  const candidatePath = surface.filePath ?? surface.title;
  const imageCandidate = isImagePath(candidatePath);
  const [reloadCount, setReloadCount] = useState(0);
  const [outcome, setOutcome] = useState<SurfacePanelOutcome | null>(null);
  const [pullBusy, setPullBusy] = useState(false);
  const [pullError, setPullError] = useState<string | null>(null);

  const token = `${surface.id}:${candidatePath}:${fallbackSurfaceId ?? ''}:${shared}:${reloadCount}`;
  const current = outcome?.token === token ? outcome : null;
  const loaded = current?.loaded ?? null;
  const textBody = current?.textBody ?? null;
  const binaryNote = current?.binaryNote ?? null;
  const error = pullError ?? current?.error ?? (!connected ? '连接电脑后查看此面板内容' : null);
  const loading = connected && !current && !pullError;

  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    const load = async (): Promise<SurfacePanelOutcome> => {
      if (imageCandidate) {
        try {
          const img = await loadRemoteImage(channel, target, candidatePath, {
            shared,
            fallbackSurfaceId: fallbackSurfaceId ?? target.surfaceId,
            force: reloadCount > 0,
          });
          return { token, loaded: img };
        } catch {
          if (!shared) {
            const snap = await loadSurfaceSnapshot(channel, target, windowId);
            return { token, loaded: snap };
          }
          throw new Error('无法读取该图片面板');
        }
      }

      const surfaceId = fallbackSurfaceId ?? target.surfaceId;
      try {
        const raw = shared
          ? await channel.call<Record<string, unknown>>('share.file.read', { path: candidatePath.replace(/^(\.\/)+/, '') }, 25_000)
          : await channel.call<Record<string, unknown>>('project.read', { workspace_id: target.workspaceId, surface_id: surfaceId, path: candidatePath }, 25_000);
        const name = typeof raw?.name === 'string' ? raw.name : surface.title;
        const size = typeof raw?.size === 'number' ? raw.size : 0;
        const mime = typeof raw?.mime_type === 'string' ? raw.mime_type : '';
        if (mime.startsWith('image/') && typeof raw?.data_base64 === 'string') {
          return {
            token,
            loaded: {
              uri: `data:${mime};base64,${raw.data_base64}`,
              name,
              size,
              mimeType: mime,
              file: { name, mime_type: mime, size, data_base64: raw.data_base64 },
            },
          };
        }
        if (typeof raw?.text === 'string') return { token, textBody: { name, size, text: raw.text } };
        return { token, binaryNote: { name, size } };
      } catch (failure) {
        if (!shared) {
          try {
            const snap = await loadSurfaceSnapshot(channel, target, windowId);
            return { token, loaded: snap };
          } catch {}
        }
        return { token, error: describeError(failure) };
      }
    };

    void load()
      .then((res) => { if (!cancelled) setOutcome(res); })
      .catch((failure: unknown) => { if (!cancelled) setOutcome({ token, error: describeError(failure) }); });
    return () => { cancelled = true; };
  }, [surface.id, surface.title, candidatePath, imageCandidate, channel, target, fallbackSurfaceId, windowId, shared, connected, reloadCount, token]);

  const pullToDevice = async () => {
    if (pullBusy) return;
    setPullBusy(true);
    setPullError(null);
    try {
      if (loaded?.file) {
        await pullData({ name: loaded.file.name, mime_type: loaded.mimeType, data_base64: loaded.file.data_base64 });
      } else if (loaded?.link) {
        await pullLink(loaded.link);
      } else if (!shared) {
        const surfaceId = fallbackSurfaceId ?? target.surfaceId;
        const link = await channel.call<{ url: string; name: string; size: number; type?: string }>(
          'project.file.link',
          { workspace_id: target.workspaceId, surface_id: surfaceId, path: candidatePath },
          60_000,
        );
        await pullLink(link);
      }
    } catch (failure) {
      setPullError(describeError(failure));
    } finally {
      setPullBusy(false);
    }
  };

  return (
    <View style={styles.panelRoot} testID="cmux-surface-preview">
      <View style={styles.panelToolbar}>
        <Text style={styles.panelTitle} numberOfLines={1}>{surface.title}</Text>
        <Pressable
          onPress={() => {
            setPullError(null);
            setReloadCount((n) => n + 1);
          }}
          disabled={loading}
          style={({ pressed }) => [styles.smallButton, (pressed || loading) && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="刷新预览"
        >
          <Text style={styles.smallButtonText}>刷新</Text>
        </Pressable>
        {(loaded?.file || loaded?.link || binaryNote) ? (
          <Pressable
            onPress={() => void pullToDevice()}
            disabled={pullBusy}
            style={({ pressed }) => [styles.smallButton, styles.smallButtonPrimary, (pressed || pullBusy) && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="取回到手机"
          >
            <Text style={styles.smallButtonPrimaryText}>{pullBusy ? '正在取回…' : '取回到手机'}</Text>
          </Pressable>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.panelCenter}>
          <ActivityIndicator size="large" color={colors.green} />
          <Text style={styles.placeholderText}>正在读取 {surface.title}…</Text>
        </View>
      ) : error ? (
        <View style={styles.panelCenter}>
          <Text style={styles.modalErrorText}>{error}</Text>
          <Pressable
            onPress={() => {
              setPullError(null);
              setReloadCount((n) => n + 1);
            }}
            style={styles.smallButton}
            accessibilityRole="button"
          >
            <Text style={styles.smallButtonText}>重试</Text>
          </Pressable>
        </View>
      ) : loaded ? (
        <Pressable
          style={styles.panelImageStage}
          onPress={() => onOpenLightbox(imageCandidate ? { kind: 'path', path: candidatePath, label: loaded.name } : { kind: 'uri', uri: loaded.uri, label: loaded.name })}
          accessibilityRole="imagebutton"
          accessibilityLabel={`全屏查看 ${loaded.name}`}
        >
          <Image source={{ uri: loaded.uri }} resizeMode="contain" style={styles.fullImage} />
        </Pressable>
      ) : textBody ? (
        <ScrollView style={styles.panelTextScroll} contentContainerStyle={styles.panelTextContent}>
          {/\.(md|markdown)$/i.test(textBody.name)
            ? <MarkdownLite text={textBody.text.slice(0, 100_000)} variant="prose" />
            : <Text selectable style={styles.panelCode}>{textBody.text.slice(0, 100_000)}</Text>}
        </ScrollView>
      ) : binaryNote ? (
        <View style={styles.panelCenter}>
          <Text style={styles.placeholderText}>{binaryNote.name} · {formatSize(binaryNote.size)}</Text>
          <Text style={styles.captionMeta}>此文件不是图片或纯文本，点右上角「取回到手机」用系统查看器打开。</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 8, marginTop: 4 },
  pressed: { opacity: 0.72 },
  placeholderCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 15,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  placeholderText: { color: colors.inkDim, fontSize: 13 },
  errorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  errorBadge: { color: colors.magenta, fontSize: 10, fontWeight: '700', fontFamily: fonts.mono },
  errorText: { flex: 1, color: colors.muted, fontSize: 12 },
  retryText: { color: colors.ink, fontSize: 12, fontWeight: '600' },
  card: {
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    maxWidth: 360,
  },
  thumbnail: {
    width: '100%',
    maxHeight: 240,
    minHeight: 110,
    backgroundColor: colors.canvas,
  },
  captionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    backgroundColor: colors.surface,
  },
  captionName: { flex: 1, color: colors.inkDim, fontSize: 11.5, fontWeight: '500' },
  captionMeta: { color: colors.muted, fontSize: 11, fontFamily: fonts.mono },
  modalRoot: { flex: 1, backgroundColor: 'rgba(6, 7, 10, 0.96)' },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.divider,
  },
  modalButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
  },
  modalTitleBox: { flex: 1, minWidth: 0 },
  modalTitle: { color: colors.ink, fontSize: 14.5, fontWeight: '700' },
  modalSubtitle: { color: colors.muted, fontSize: 11, fontFamily: fonts.mono },
  actionPill: {
    paddingHorizontal: 14,
    height: 34,
    justifyContent: 'center',
    borderRadius: 17,
    backgroundColor: colors.surfaceRaised,
  },
  actionPillPrimary: { backgroundColor: colors.ink },
  actionPillText: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  actionPillPrimaryText: { color: colors.canvas, fontSize: 13, fontWeight: '700' },
  modalStage: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  modalErrorBox: { alignItems: 'center', gap: 12, paddingHorizontal: 24 },
  modalErrorText: { color: colors.red, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  zoomScroll: { flex: 1, width: '100%' },
  zoomContent: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  fullImage: { width: '100%', height: '100%' },
  panelRoot: { flex: 1, backgroundColor: colors.canvas },
  panelToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.divider,
    backgroundColor: colors.surface,
  },
  panelTitle: { flex: 1, color: colors.ink, fontSize: 13, fontWeight: '600' },
  smallButton: { paddingHorizontal: 13, height: 30, justifyContent: 'center', borderRadius: 15, backgroundColor: colors.surfaceRaised },
  smallButtonPrimary: { backgroundColor: colors.ink },
  smallButtonText: { color: colors.ink, fontSize: 12.5, fontWeight: '600' },
  smallButtonPrimaryText: { color: colors.canvas, fontSize: 12.5, fontWeight: '700' },
  panelCenter: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
  panelImageStage: { flex: 1, padding: 10 },
  panelTextScroll: { flex: 1 },
  panelTextContent: { padding: 16 },
  panelCode: { color: colors.ink, fontFamily: fonts.mono, fontSize: 12, lineHeight: 19 },
});
