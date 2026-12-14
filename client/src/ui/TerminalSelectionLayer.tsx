import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';

import { colors } from './theme';

export type SelectionHandle = 'start' | 'end';
/** Where the selection's ends are drawn: line indices bottom-up, points from the text's left edge. */
export type SelectionGeometry = { startIndex: number; startX: number; endIndex: number; endX: number };
export type SelectionLayerHandle = {
  /** The list moved: the handles follow its offset (from the bottom) and the sideways scroll. */
  sync(offset: number, horizontal: number): void;
};

type Props = {
  /** Null while nothing is selected: the layer draws nothing but keeps following the list. */
  geometry: SelectionGeometry | null;
  /** How far line `index`'s text reaches, in points: the highlight of a fully selected line. */
  lineWidth(index: number): number;
  lineHeight: number;
  /** Space left of column 0 inside the viewport. */
  inset: number;
  /** Space below line 0 inside the viewport (the inverted list's padding). */
  bottomInset: number;
  viewportHeight: number;
  /** A handle is being dragged to (x, y) in the viewport, the point it marks between characters. */
  onDrag(handle: SelectionHandle, x: number, y: number): void;
  onDragEnd(): void;
  onCopy(): void;
  onPreviewImage?: () => void;
  onSelectAll(): void;
  onCancel(): void;
  ref?: Ref<SelectionLayerHandle>;
};

const HANDLE_TOUCH = 44;
const KNOB = 14;
const BAR_HEIGHT = 40;
const BAR_GAP = 8;

/**
 * Over the terminal while text is selected: a handle at each end of the
 * selection, dragged to change it, and a bar with 复制, 全选 and 取消 above
 * the selection (below it, or at the top, when there is no room). The bar
 * hides while a handle moves, like the system's edit menu.
 */
export function TerminalSelectionLayer({ geometry, lineWidth, lineHeight, inset, bottomInset, viewportHeight, onDrag, onDragEnd, onCopy, onPreviewImage, onSelectAll, onCancel, ref }: Props) {
  const [scroll, setScroll] = useState({ offset: 0, horizontal: 0 });
  const [moving, setMoving] = useState(false);
  useImperativeHandle(ref, () => ({
    sync: (offset, horizontal) => setScroll((current) => (current.offset === offset && current.horizontal === horizontal ? current : { offset, horizontal })),
  }));

  const lineBottom = (index: number) => viewportHeight - (bottomInset + index * lineHeight - scroll.offset);
  const startTop = geometry ? lineBottom(geometry.startIndex) - lineHeight : 0;
  const startX = geometry ? inset + geometry.startX - scroll.horizontal : 0;
  const endBottom = geometry ? lineBottom(geometry.endIndex) : 0;
  const endX = geometry ? inset + geometry.endX - scroll.horizontal : 0;

  // The point a held handle marks, in the middle of its line when the drag
  // began; the finger's travel moves it, so the finger never covers the text.
  const anchor = useRef({ x: 0, y: 0 });
  const startPan = usePanGesture({
    runOnJS: true,
    minDistance: 0,
    maxPointers: 1,
    // Nothing under a handle needs cancelling, and a late cancel could reach the next tap.
    cancelsJSResponder: false,
    onActivate: () => {
      anchor.current = { x: startX, y: startTop + lineHeight / 2 };
      setMoving(true);
    },
    onUpdate: (event) => onDrag('start', anchor.current.x + event.translationX, anchor.current.y + event.translationY),
    onDeactivate: () => { setMoving(false); onDragEnd(); },
  });
  const endPan = usePanGesture({
    runOnJS: true,
    minDistance: 0,
    maxPointers: 1,
    // Nothing under a handle needs cancelling, and a late cancel could reach the next tap.
    cancelsJSResponder: false,
    onActivate: () => {
      anchor.current = { x: endX, y: endBottom - lineHeight / 2 };
      setMoving(true);
    },
    onUpdate: (event) => onDrag('end', anchor.current.x + event.translationX, anchor.current.y + event.translationY),
    onDeactivate: () => { setMoving(false); onDragEnd(); },
  });
  if (!geometry) return null;

  // The highlight, over the lines on screen (a selection of everything can span thousands).
  const highlights: { index: number; left: number; top: number; width: number }[] = [];
  const firstShown = Math.max(geometry.endIndex, Math.floor((scroll.offset - bottomInset) / lineHeight) - 1);
  const lastShown = Math.min(geometry.startIndex, Math.ceil((scroll.offset - bottomInset + viewportHeight) / lineHeight) + 1);
  for (let index = firstShown; index <= lastShown; index++) {
    const from = index === geometry.startIndex ? geometry.startX : 0;
    const to = index === geometry.endIndex ? geometry.endX : lineWidth(index);
    if (to > from) highlights.push({ index, left: inset + from - scroll.horizontal, top: lineBottom(index) - lineHeight, width: to - from });
  }

  const roomAbove = startTop - BAR_GAP - BAR_HEIGHT - KNOB;
  const roomBelow = endBottom + BAR_GAP + KNOB;
  const barTop = roomAbove >= 0 && roomAbove < viewportHeight ? roomAbove
    : roomBelow + BAR_HEIGHT <= viewportHeight && roomBelow >= 0 ? roomBelow
    : BAR_GAP;

  return (
    <View style={[StyleSheet.absoluteFill, styles.clip]} pointerEvents="box-none" testID="terminal-selection">
      {highlights.map((rect) => <View key={rect.index} pointerEvents="none" style={[styles.highlight, { left: rect.left, top: rect.top, width: rect.width, height: lineHeight }]} />)}
      {/* Both handles stay mounted off screen (clipped): unmounting a held one would end its drag. */}
      <GestureDetector gesture={startPan}>
        <View testID="terminal-selection-start" accessibilityLabel="选择起点"
          style={[styles.handle, { left: startX - HANDLE_TOUCH / 2, top: startTop - KNOB - 6, height: lineHeight + KNOB + 10 }]}>
          <View style={[styles.knob, { top: 4 }]} />
          <View style={[styles.bar, { top: KNOB + 4, height: lineHeight + 2 }]} />
        </View>
      </GestureDetector>
      <GestureDetector gesture={endPan}>
        <View testID="terminal-selection-end" accessibilityLabel="选择终点"
          style={[styles.handle, { left: endX - HANDLE_TOUCH / 2, top: endBottom - lineHeight - 2, height: lineHeight + KNOB + 10 }]}>
          <View style={[styles.bar, { top: 0, height: lineHeight + 2 }]} />
          <View style={[styles.knob, { top: lineHeight + 2 }]} />
        </View>
      </GestureDetector>
      {!moving ? (
        <View style={[styles.menu, { top: barTop }]} testID="terminal-selection-menu">
          {onPreviewImage ? <>
            <MenuButton label="看图" onPress={onPreviewImage} strong />
            <View style={styles.divider} />
          </> : null}
          <MenuButton label="复制" onPress={onCopy} strong={!onPreviewImage} />
          <View style={styles.divider} />
          <MenuButton label="全选" onPress={onSelectAll} />
          <View style={styles.divider} />
          <MenuButton label="取消" onPress={onCancel} />
        </View>
      ) : null}
    </View>
  );
}

function MenuButton({ label, onPress, strong = false }: { label: string; onPress: () => void; strong?: boolean }) {
  return (
    <Pressable onPress={onPress} hitSlop={4} accessibilityRole="button" accessibilityLabel={label === '看图' ? '查看选中的图片路径' : label === '复制' ? '复制选中的文字' : label === '全选' ? '选择全部已加载的输出' : '取消选择'}
      style={({ pressed }) => [styles.menuButton, pressed && styles.menuButtonPressed]}>
      <Text style={[styles.menuText, strong && styles.menuTextStrong]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  highlight: { position: 'absolute', backgroundColor: 'rgba(122, 162, 247, 0.38)' },
  handle: { position: 'absolute', width: HANDLE_TOUCH, alignItems: 'center' },
  knob: { position: 'absolute', width: KNOB, height: KNOB, borderRadius: KNOB / 2, backgroundColor: colors.blue },
  bar: { position: 'absolute', width: 2, backgroundColor: colors.blue },
  menu: {
    position: 'absolute', alignSelf: 'center', height: BAR_HEIGHT, flexDirection: 'row', alignItems: 'center',
    backgroundColor: colors.surfaceRaised, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 6,
  },
  menuButton: { height: BAR_HEIGHT, minWidth: 56, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  menuButtonPressed: { backgroundColor: colors.surface },
  menuText: { color: colors.ink, fontSize: 15 },
  menuTextStrong: { color: colors.blue, fontWeight: '600' },
  divider: { width: StyleSheet.hairlineWidth, height: 22, backgroundColor: colors.divider },
});
