import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type TextStyle,
  type ScrollViewInstance,
} from 'react-native';
import { GestureDetector, useLongPressGesture, useNativeGesture, usePanGesture, usePinchGesture, useSimultaneousGestures } from 'react-native-gesture-handler';
import * as Haptics from 'expo-haptics';

import type { ScreenInlineImage } from '../protocol/frames';
import type { TerminalSession, TerminalState } from '../session/terminalSession';
import { DEFAULT_ATTR } from '../terminal/ansi';
import { LayoutCache, type Span } from '../terminal/layout';
import { cellRuns } from '../terminal/cellRuns';
import { codePointWidth } from '../terminal/cellWidth';
import { desktopBridge } from '../platform/desktop';
import { terminalLineData, useTerminalCopy } from '../input/terminalCopy';
import { cellOfOffset, offsetOfCell, paintSelection, rangeIn, selectedCells, textOffset } from '../input/terminalMouseSelect';
import { TERMINAL_CURSOR_DATA } from '../input/terminalFocus';
import { makeReadingPosition, PositionedLineCache, positionedLineKey, restoredLineIndex, type PositionedLine, type ReadingPosition } from '../session/readingPosition';
import { styleForAttr, terminalColors, type TerminalColors } from '../terminal/palette';
import { useAppearance } from '../state/appearance';
import { clampFontSize, setPrefs, usePrefs } from '../state/prefs';
import { colors, fonts, MONO_ADVANCE_EM } from './theme';
import { fileName } from '../session/filePreview';
import { extractMessageImages, hasTerminalInlineGraphics, isImagePath } from '../terminal/imagePaths';
import { asPath } from '../terminal/paths';
import { TerminalInlineImage } from './TerminalInlineImage';
import { useTerminalImages } from './terminalImageContext';
import type { ConversationImages } from './useConversationImages';
import { TerminalTools } from './TerminalTools';
import { TerminalFindBar } from './TerminalFindBar';
import { desktopFontSize, showDesktopFontSize } from './terminalZoom';
import { useTerminalWheel } from '../input/terminalWheel';
import { PROGRAM_ROWS_PER_UNIT, PROGRAM_TOUCH_MAX_QUEUED, programDragTravel, programFlingTravel, programScrollUnits } from '../terminal/programScroll';
import { findNeedle, findRanges, firstLineOfRow, markSpans } from '../terminal/find';
import { matchingRows, plainTerminalRows } from '../terminal/textTools';
import { screenRepainted } from '../terminal/screenSwitch';
import {
  boundaryAtColumn, cellAtColumn, cellTexts, columnOfCell, comparePoints, drawnWidths, orderedSelection, selectionText, wordAt,
  type SelectionPoint, type TerminalSelection,
} from '../terminal/selection';
import * as Clipboard from '../platform/clipboard';
import { TerminalSelectionLayer, type SelectionGeometry, type SelectionHandle, type SelectionLayerHandle } from './TerminalSelectionLayer';

const SIDE_PADDING = 8;
/** The inverted list's `paddingTop`: space below its newest line. */
const LIST_BOTTOM_PADDING = 4;
const EMPTY_SPANS: readonly Span[] = [];

type InlineOpenTarget = {
  path?: string;
  uri?: string;
  label: string;
  leftPx: number;
  widthPx: number;
  fullRowTap: boolean;
};

type InlineRenderSpec = {
  slotKey: string;
  path?: string;
  uri?: string;
  label: string;
  mimeType?: string;
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
  framed: boolean;
};

type InlineLineSlot = {
  render?: InlineRenderSpec;
  open: InlineOpenTarget;
};

type RowImageCard = {
  key: string;
  path?: string;
  uri?: string;
  mimeType?: string;
  label: string;
  rowIndex: number;
};

const EMPTY_INLINE_SLOTS: ReadonlyMap<string, InlineLineSlot> = new Map();

/**
 * The terminal pane's last measured size. Switching terminals mounts a new
 * view; starting from this size draws its first frame at the right width
 * instead of the placeholder.
 */
const lastViewport = { width: 0, height: 0 };

/**
 * Each terminal's last reported column count. A new view fits the desktop
 * text to it from the first frame, before `terminal.replay` answers, instead
 * of drawing at full size and then shrinking.
 */
const knownColumns = new Map<string, number>();
const KNOWN_COLUMNS_MAX = 64;

export function terminalColumns(width: number, fontSize: number): number {
  // One point of slack keeps rounding from pushing the last cell off the line.
  return Math.max(10, Math.floor((width - SIDE_PADDING * 2 - 1) / (fontSize * MONO_ADVANCE_EM)));
}

type Props = {
  session: TerminalSession;
  state: TerminalState;
  fontSize: number;
  onFontSizeChange: (size: number) => void;
  /** Shown while there is nothing to draw yet. */
  placeholder: string | null;
  /** A button under the placeholder, such as "重试" after the terminal could not be opened. */
  placeholderAction?: { label: string; onPress: () => void } | null;
  /** Tap on terminal text: focus desktop input or hide the phone keyboard. */
  onTap: () => void;
  readOnly?: boolean;
  active?: boolean;
  /**
   * Phones: no tool row above the terminal (the screen's menu opens the tools
   * through `ref`), and history status floats over the text only while
   * browsing, so every other point goes to terminal lines.
   */
  compact?: boolean;
  /**
   * Desktop window: the screen's header holds the wrap and search buttons,
   * so there is no tool row, and history status floats as on phones.
   */
  toolsInHeader?: boolean;
  /** The find bar closed: the screen puts focus back in the terminal input. */
  onFindClosed?: () => void;
  /**
   * The latest turn's images of the conversation this terminal runs (Codex,
   * Claude Code), offered beside the image paths found on screen: the
   * agent's TUI prints only text (useConversationImages).
   */
  agentImages?: ConversationImages;
  ref?: Ref<TerminalViewHandle>;
};

export type TerminalViewHandle = {
  /** Search: the find bar over the terminal on the desktop (⌘F), the search and copy sheet on phones. */
  openTools: () => void;
  /** The search and copy sheet, on every platform: paging through the loaded output and copying it. */
  openOutput: () => void;
};

/**
 * The terminal as an inverted list of fixed-height lines: index 0 is the
 * bottom line, so new output stays pinned to the bottom without scrolling.
 *
 * Scrolling up more than two lines freezes the view (`startBrowsing`) so live
 * output cannot move the text being read; nearing the top loads older pages
 * with `surface.history`. Back at the bottom the live screen resumes. Pinch
 * changes the font size.
 */
export function TerminalView({ session, state, fontSize, onFontSizeChange, placeholder, placeholderAction = null, onTap, readOnly = false, active = true, compact = false, toolsInHeader = false, onFindClosed, agentImages, ref }: Props) {
  const [width, setWidth] = useState(() => lastViewport.width);
  const [viewportHeight, setViewportHeight] = useState(() => lastViewport.height);
  const [toolsOpen, setToolsOpen] = useState(false);
  const prefs = usePrefs();
  // The desktop shows the computer's grid as is by default; phones wrap.
  const desktop = desktopBridge() !== null;
  const terminalWrap = desktop ? prefs.desktopTerminalWrap : prefs.terminalWrap;
  const setTerminalWrap = (wrap: boolean) => setPrefs(desktop ? { desktopTerminalWrap: wrap } : { terminalWrap: wrap });
  const wasLiveBeforeTools = useRef(false);
  const [cache] = useState(() => new LayoutCache());
  const [positioned] = useState(() => new PositionedLineCache());
  const [pinchSize, setPinchSize] = useState<number | null>(null);
  const pinchBase = useRef(fontSize);
  const list = useRef<FlatList<PositionedLine>>(null);
  const horizontal = useRef<ScrollViewInstance>(null);
  const horizontalOffset = useRef(0);
  const restored = useRef<typeof state.restoredReading>(null);
  const lastFromBottom = useRef(0);
  const laidOut = useRef('');
  const viewPosition = useRef<ReadingPosition | null>(null);
  const shortHistory = useRef(false);
  const requestedOffset = useRef<number | null>(null);
  const dragging = useRef(false);
  const wheeling = useRef(false);
  const expanders = useRef(new Map<string, () => void>());
  const wheelCarry = useRef(0);
  const touchCarry = useRef(0);
  const [programNotice, setProgramNotice] = useState<string | null>(null);
  const programNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRange = useRef(0);
  const historyRunway = useRef(0);
  const lastScrollSample = useRef({ at: 0, offset: 0 });
  const savedPosition = useRef<ReadingPosition | null>(null);
  // The web has no drag-end or momentum events: a pause in scroll events ends the gesture.
  const scrollEndTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleRef = useRef<() => void>(() => {});
  // One tap handler for every line, so a new `onTap` from the screen does not redraw them all.
  const tapRef = useRef(onTap);
  useLayoutEffect(() => { tapRef.current = onTap; });
  // A tap while text is selected only ends the selection.
  const endSelectionRef = useRef<(() => void) | null>(null);
  // The touch that made a selection can still end as a tap on its line
  // (the long press does not always cancel the line's own press): ignore it.
  const longPressing = useRef(false);
  const longPressEnded = useRef(0);
  /** Desktop: the click that ends the press which made a selection (a drag, a double click) is not a tap. */
  const swallowTap = useRef(false);
  const tap = useCallback(() => {
    if (swallowTap.current) { swallowTap.current = false; return; }
    if (longPressing.current || Date.now() - longPressEnded.current < LONG_PRESS_TAP_GUARD_MS) return;
    if (endSelectionRef.current) endSelectionRef.current();
    else tapRef.current();
  }, []);
  // The line under a finger that is down, from the line itself: a long press
  // starts there, whatever the last scroll event said about the offset.
  const pressedLine = useRef<{ line: PositionedLine; x: number; at: number } | null>(null);
  const pressIn = useCallback((line: PositionedLine, x: number) => { pressedLine.current = { line, x, at: Date.now() }; }, []);
  const pressOut = useCallback(() => { pressedLine.current = null; }, []);
  // Phones and tablets: a long press selects text (the desktop selects as in a browser).
  const nativeSelect = Platform.OS !== 'web';
  // Kept with what it was made on: rewrapped lines, another terminal, input,
  // or leaving the frozen screen ends it.
  const [storedSelection, setStoredSelection] = useState<{ selection: TerminalSelection; key: string; session: TerminalSession; frozen: readonly string[] | null } | null>(null);
  const selectionRef = useRef<TerminalSelection | null>(null);
  const wasLiveBeforeSelect = useRef(false);
  const autoScrollStep = useRef<() => void>(() => {});
  const longPressHandler = useRef<(x: number, y: number) => void>(() => {});
  const movingEnd = useRef<SelectionHandle>('end');
  const selectionLayer = useRef<SelectionLayerHandle>(null);
  const dragPoint = useRef<{ x: number; y: number } | null>(null);
  const autoScroll = useRef<ReturnType<typeof setInterval> | null>(null);
  /** The list's raw offset from the bottom, from every scroll event. */
  const scrollOffset = useRef(0);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const copyNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The desktop's find bar (⌘F); phones keep the search and copy sheet.
  const inlineFind = !compact && Platform.OS === 'web';
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  /** Steps from the newest match toward older ones. */
  const [findStep, setFindStep] = useState(0);
  const [findFocus, setFindFocus] = useState(0);
  const wasLiveBeforeFind = useRef(false);
  const revealedMatch = useRef('');
  // Desktop: unwrapped, the computer's columns fit the window (at most the
  // chosen size) unless ⌘= / ⌘- fixed a size, which then scrolls sideways or wraps.
  const columnsKey = state.target ? `${state.target.workspaceId}\u0000${state.target.surfaceId}` : '';
  const gridColumns = state.terminalColumns ?? knownColumns.get(columnsKey) ?? null;
  useEffect(() => {
    if (!columnsKey || !state.terminalColumns) return;
    knownColumns.delete(columnsKey);
    knownColumns.set(columnsKey, state.terminalColumns);
    while (knownColumns.size > KNOWN_COLUMNS_MAX) knownColumns.delete(knownColumns.keys().next().value!);
  }, [columnsKey, state.terminalColumns]);
  const size = pinchSize ?? (desktop
    ? desktopFontSize({ preference: fontSize, zoom: prefs.desktopFontZoom ?? null, wrap: terminalWrap, width, columns: gridColumns })
    : fontSize);
  // ⌘= / ⌘- and settings' A− / A+ step from what is on screen.
  useEffect(() => {
    if (desktop) showDesktopFontSize(size);
  }, [desktop, size]);
  const look = useAppearance();
  // Passed down to every line and span: their styles depend on it, and React Compiler memoizes them by their props.
  const tint = terminalColors(look);
  const lineHeight = Math.round(size * look.lineHeight);
  const columns = width > 0 ? terminalColumns(width, size) : 0;
  const browse = state.browse;
  const wasBrowsing = useRef(Boolean(browse));
  const seenInputRevision = useRef(state.inputRevision ?? 0);
  const applicationScroll = state.applicationScroll;
  const applicationEnabled = Boolean(applicationScroll);
  useEffect(() => () => session.stopApplicationScroll(), [session]);
  useEffect(() => () => { if (programNoticeTimer.current) clearTimeout(programNoticeTimer.current); }, []);
  useEffect(() => {
    if (active && state.subscription === 'live') void session.inspectScrollMode().then(() => session.prepareHistory());
  }, [session, state.subscription, active]);
  useEffect(() => {
    if (active && state.subscription === 'live') session.prepareHistory();
  }, [session, state.subscription, state.screen.rows, applicationEnabled, browse, active]);
  // Starting or quitting a full-screen program (claude, vim) repaints the whole
  // screen and changes how scrolling works: ask the computer again.
  const watchedScreen = useRef<readonly string[] | null>(null);
  const repaintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRepaintCheck = useRef(0);
  const screenRows = state.screen.rows;
  const liveScreen = active && state.subscription === 'live' && !state.fromCache;
  useEffect(() => {
    const previous = watchedScreen.current;
    watchedScreen.current = liveScreen ? screenRows : null;
    if (!liveScreen || !previous || repaintTimer.current || !screenRepainted(previous, screenRows)) return;
    const wait = Math.max(REPAINT_SETTLE_MS, lastRepaintCheck.current + REPAINT_INTERVAL_MS - Date.now());
    repaintTimer.current = setTimeout(() => {
      repaintTimer.current = null;
      lastRepaintCheck.current = Date.now();
      void session.inspectScrollMode();
    }, wait);
  }, [session, screenRows, liveScreen]);
  useEffect(() => () => {
    if (repaintTimer.current) clearTimeout(repaintTimer.current);
    if (scrollEndTimer.current) clearTimeout(scrollEndTimer.current);
  }, []);
  const rows = browse ? browse.frozenRows : state.screen.rows;
  const olderRows = browse?.olderRows;
  const allRows = useMemo(() => [...(olderRows ?? []), ...rows], [olderRows, rows]);
  const rawColumns = useMemo(() => terminalWrap ? 0 : allRows.reduce((max, row) => Math.max(max, cache.rowColumns(row)), 1), [allRows, terminalWrap, cache]);
  const contentWidth = terminalWrap ? width : Math.max(width, rawColumns * size * MONO_ADVANCE_EM + SIDE_PADDING * 2 + 2);
  // Line height too: a new one moves every row, so the reading position is restored by line.
  const layoutKey = `${terminalWrap}:${columns}:${size}:${lineHeight}:${viewportHeight}`;
  const selectionScope = `${terminalWrap}:${columns}:${size}:${state.inputRevision ?? 0}:${active}`;
  // Back on the live screen the selection is gone for good: a screen frozen
  // again later counts its rows from another bottom. So is a reloaded one.
  const [wasFrozen, setWasFrozen] = useState(Boolean(browse));
  if (wasFrozen !== Boolean(browse)) {
    setWasFrozen(Boolean(browse));
    if (!browse && storedSelection) setStoredSelection(null);
  }
  const selection = storedSelection && storedSelection.key === selectionScope && storedSelection.session === session
    && browse && storedSelection.frozen === browse.frozenRows ? storedSelection.selection : null;

  const imageCtx = useTerminalImages();
  const gridPlacements = useMemo<readonly ScreenInlineImage[]>(() => {
    if (!imageCtx) return [];
    if (!browse) return state.screen.inlineImages ?? [];
    const olderLen = browse.olderRows.length;
    const shiftedFrozen = (browse.frozenInlineImages ?? []).map((img) => ({ ...img, row: img.row + olderLen }));
    if (browse.kind === 'application') return shiftedFrozen;
    return [...(browse.olderInlineImages ?? []), ...shiftedFrozen];
  }, [imageCtx, browse, state.screen.inlineImages]);

  const cardPlacements = useMemo<readonly RowImageCard[]>(() => {
    if (!imageCtx || !allRows.length) return [];
    const coveredPaths = new Set<string>();
    for (const img of gridPlacements) coveredPaths.add(img.path.replace(/^\.\//, ''));
    const isCoveredRow = (rowIndex: number) => gridPlacements.some((g) => rowIndex >= g.row - 1 && rowIndex < g.row + g.rows);

    const found: RowImageCard[] = [];
    const scanLimit = Math.max(0, allRows.length - 200);
    for (let i = allRows.length - 1; i >= scanLimit && found.length < 4; i--) {
      if (isCoveredRow(i)) continue;
      const raw = allRows[i];
      if (!raw || !raw.includes('.')) continue;
      const plain = plainTerminalRows([raw])[0];
      if (!plain || !plain.includes('.')) continue;
      const extracted = extractMessageImages(plain, undefined, 4 - found.length);
      for (const item of extracted) {
        if (!item.path) continue;
        const norm = item.path.replace(/^\.\//, '');
        if (coveredPaths.has(norm)) continue;
        coveredPaths.add(norm);
        found.push({
          key: `row:${item.path}`,
          path: item.path,
          ...(item.mimeType ? { mimeType: item.mimeType } : {}),
          label: fileName(item.path) || item.label,
          rowIndex: i,
        });
        if (found.length >= 4) break;
      }
    }

    if (agentImages?.images.length) {
      let anchorRow = allRows.length - 1;
      const bottomScan = Math.max(0, allRows.length - 40);
      for (let i = allRows.length - 1; i >= bottomScan; i--) {
        if (plainTerminalRows([allRows[i]])[0]?.trim()) {
          anchorRow = i;
          break;
        }
      }
      for (let idx = 0; idx < agentImages.images.length && found.length < 6; idx++) {
        const img = agentImages.images[idx];
        const norm = img.path ? img.path.replace(/^\.\//, '') : '';
        if (norm && coveredPaths.has(norm)) continue;
        if (!img.path && !img.uri) continue;
        if (norm) coveredPaths.add(norm);
        const label = img.path
          ? fileName(img.path)
          : `${agentImages.label || '对话'} 图片${agentImages.images.length > 1 ? ` ${idx + 1}` : ''}`;
        found.push({
          key: `agent:${img.path ?? img.uri ?? idx}`,
          ...(img.path ? { path: img.path } : {}),
          ...(img.uri ? { uri: img.uri } : {}),
          ...(img.mimeType ? { mimeType: img.mimeType } : {}),
          label,
          rowIndex: anchorRow,
        });
      }
    }
    return found;
  }, [imageCtx, allRows, gridPlacements, agentImages]);

  const cursor = columns > 0 ? liveCursor(state, rows, (row) => cache.get(row, columns, terminalWrap).length === 1) : null;
  // A cursor or inline graphic on a blank bottom row keeps that row from being trimmed as padding.
  const maxPlacementEnd = useMemo(() => gridPlacements.reduce((max, img) => Math.max(max, img.row + img.rows), 0), [gridPlacements]);
  const keepRows = Math.max(cursor ? allRows.length - cursor.rowFromBottom : 0, Math.min(allRows.length, maxPlacementEnd));
  const { lines, inlineSlots, inlineSlotsRevision } = useMemo(() => {
    if (columns === 0) return { lines: [] as PositionedLine[], inlineSlots: EMPTY_INLINE_SLOTS, inlineSlotsRevision: '' };
    const baseLines = positioned.lines(allRows, columns, cache, terminalWrap, keepRows);
    if (!gridPlacements.length && !cardPlacements.length) {
      return { lines: baseLines, inlineSlots: EMPTY_INLINE_SLOTS, inlineSlotsRevision: '' };
    }

    const slots = new Map<string, InlineLineSlot>();
    const revParts: string[] = [];
    const availWidth = Math.max(140, (terminalWrap ? width : contentWidth) - SIDE_PADDING * 2);
    const cardWidthPx = Math.min(availWidth, 340);
    const cardRows = Math.max(5, Math.min(10, Math.round(140 / Math.max(12, lineHeight))));

    let mergedLines = baseLines;
    if (cardPlacements.length > 0) {
      const cardsByRFB = new Map<number, RowImageCard[]>();
      for (const card of cardPlacements) {
        const rfb = allRows.length - 1 - card.rowIndex;
        if (rfb < 0) continue;
        const list = cardsByRFB.get(rfb) ?? [];
        list.push(card);
        cardsByRFB.set(rfb, list);
      }
      if (cardsByRFB.size > 0) {
        const expanded: PositionedLine[] = [];
        for (const line of baseLines) {
          if (line.segmentFromBottom === 0) {
            const cards = cardsByRFB.get(line.rowFromBottom);
            if (cards?.length) {
              const totalSpacers = cards.length * cardRows;
              for (let seg = -totalSpacers; seg <= -1; seg++) {
                expanded.push({ spans: EMPTY_SPANS, plain: '', rowFromBottom: line.rowFromBottom, segmentFromBottom: seg });
              }
              cards.forEach((card, cIdx) => {
                const topSeg = -(cIdx * cardRows + 1);
                const botSeg = -((cIdx + 1) * cardRows);
                const heightPx = Math.max(lineHeight * 2, cardRows * lineHeight - 6);
                const open: InlineOpenTarget = {
                  path: card.path,
                  uri: card.uri,
                  label: card.label,
                  leftPx: 0,
                  widthPx: cardWidthPx,
                  fullRowTap: true,
                };
                for (let seg = botSeg; seg <= topSeg; seg++) {
                  const k = positionedLineKey({ rowFromBottom: line.rowFromBottom, segmentFromBottom: seg });
                  slots.set(k, seg === topSeg
                    ? {
                        open,
                        render: {
                          slotKey: `${card.key}@${line.rowFromBottom}`,
                          path: card.path,
                          uri: card.uri,
                          label: card.label,
                          mimeType: card.mimeType,
                          leftPx: 0,
                          topPx: 3,
                          widthPx: cardWidthPx,
                          heightPx,
                          framed: true,
                        },
                      }
                    : { open });
                }
                revParts.push(`c:${card.key}:${line.rowFromBottom}:${cardWidthPx}x${heightPx}`);
              });
            }
          }
          expanded.push(line);
        }
        mergedLines = expanded;
      }
    }

    if (gridPlacements.length > 0 && allRows.length > 0) {
      const cellPx = size * MONO_ADVANCE_EM;
      for (const img of gridPlacements) {
        const startRow = Math.max(0, Math.min(allRows.length - 1, img.row));
        const endRow = Math.max(startRow, Math.min(allRows.length - 1, img.row + img.rows - 1));
        const topRFB = allRows.length - 1 - startRow;
        const botRFB = allRows.length - 1 - endRow;
        const covered: PositionedLine[] = [];
        for (const l of mergedLines) {
          if (l.segmentFromBottom >= 0 && l.rowFromBottom >= botRFB && l.rowFromBottom <= topRFB) {
            covered.push(l);
          }
        }
        if (!covered.length) continue;
        const anchorLine = covered[covered.length - 1];
        const leftPx = Math.max(0, Math.min(availWidth - 48, Math.round((img.col ?? 0) * cellPx)));
        const maxBoxWidth = Math.max(48, availWidth - leftPx);
        const widthPx = img.cols ? Math.max(48, Math.min(maxBoxWidth, Math.round(img.cols * cellPx))) : maxBoxWidth;
        const heightPx = Math.max(lineHeight, covered.length * lineHeight);
        const label = fileName(img.path) || '终端图片';
        for (const l of covered) {
          const k = positionedLineKey(l);
          if (slots.has(k)) continue;
          const open: InlineOpenTarget = {
            path: img.path,
            label,
            leftPx,
            widthPx,
            fullRowTap: !l.plain.trim(),
          };
          slots.set(k, l === anchorLine
            ? {
                open,
                render: {
                  slotKey: img.key,
                  path: img.path,
                  label,
                  leftPx,
                  topPx: 0,
                  widthPx,
                  heightPx,
                  framed: false,
                },
              }
            : { open });
        }
        revParts.push(`g:${img.key}:${topRFB}-${botRFB}:${widthPx}x${heightPx}`);
      }
    }

    return { lines: mergedLines, inlineSlots: slots, inlineSlotsRevision: revParts.join('|') };
  }, [allRows, columns, cache, positioned, terminalWrap, keepRows, gridPlacements, cardPlacements, width, contentWidth, lineHeight, size]);

  const restoreOffset = useCallback(() => {
    if (!list.current || viewportHeight <= 0 || !lines.length) return;
    const changedLayout = laidOut.current !== layoutKey;
    const position = (changedLayout ? viewPosition.current : null) ?? state.restoredReading;
    laidOut.current = layoutKey;
    if (dragging.current) {
      restored.current = state.restoredReading;
      return;
    }
    if (!position || (!changedLayout && restored.current === position)) return;
    const index = restoredLineIndex(lines, position);
    if (index < 0) return;
    restored.current = state.restoredReading;
    const offset = Math.min(index * lineHeight, Math.max(0, lines.length * lineHeight - viewportHeight));
    lastFromBottom.current = offset;
    requestedOffset.current = offset;
    list.current?.scrollToOffset({ offset, animated: false });
    if (!terminalWrap) horizontal.current?.scrollTo({ x: position.horizontalColumns * size * MONO_ADVANCE_EM, animated: false });
  }, [state.restoredReading, lines, lineHeight, size, terminalWrap, viewportHeight, layoutKey]);
  useEffect(() => {
    if (!state.restoredReading) restored.current = null;
    restoreOffset();
  }, [state.restoredReading, restoreOffset]);
  useEffect(() => {
    const inputChanged = seenInputRevision.current !== (state.inputRevision ?? 0);
    if (inputChanged || (wasBrowsing.current && !browse)) {
      // Input can end history browsing outside this view. Clear its old offset
      // as well, or a stale native scroll event immediately freezes it again.
      shortHistory.current = false;
      viewPosition.current = null;
      savedPosition.current = null;
      lastFromBottom.current = 0;
      requestedOffset.current = 0;
      list.current?.scrollToOffset({ offset: 0, animated: false });
    }
    wasBrowsing.current = Boolean(browse);
    seenInputRevision.current = state.inputRevision ?? 0;
  }, [browse, state.inputRevision]);

  const savePosition = () => {
    const current = session.getState();
    if (!current.browse || current.restoringReading || !lines.length) return;
    const index = Math.max(0, Math.min(lines.length - 1, Math.round(lastFromBottom.current / lineHeight)));
    const position = makeReadingPosition(allRows, lines[index], horizontalOffset.current / (size * MONO_ADVANCE_EM));
    viewPosition.current = position;
    // Several end signals can describe one stop (wheel end, web scroll end).
    const saved = savedPosition.current;
    if (saved && saved.anchor === position.anchor && saved.rowFromBottom === position.rowFromBottom
      && saved.segmentFromBottom === position.segmentFromBottom && saved.horizontalColumns === position.horizontalColumns) return;
    savedPosition.current = position;
    session.rememberReading(position);
  };

  const lineStyle = useMemo<TextStyle>(
    () => ({
      fontFamily: tint.font.mono,
      fontSize: size,
      lineHeight,
      height: lineHeight,
      color: tint.fg,
      includeFontPadding: false,
      ...(Platform.OS === 'web' ? WEB_LINE : null),
    }),
    // A new style redraws every line, whose spans then read the new colours.
    [size, lineHeight, tint],
  );

  const nativeScroll = useNativeGesture({});
  const pinch = usePinchGesture({
    runOnJS: true,
    simultaneousWith: nativeScroll,
    onActivate: () => {
      session.stopApplicationScroll();
      // The desktop pinches what it shows (a fitted size, or the zoom).
      pinchBase.current = desktop ? size : fontSize;
    },
    onUpdate: (event) => {
      const next = clampFontSize(pinchBase.current * event.scale);
      setPinchSize((current) => (current === next ? current : next));
    },
    onDeactivate: (event) => {
      const next = clampFontSize(pinchBase.current * event.scale);
      // The desktop terminal draws `desktopFontZoom` over the preference, so a pinch sets that.
      if (desktop) setPrefs({ desktopFontZoom: next });
      else onFontSizeChange(next);
      setPinchSize(null);
    },
  });

  // Phones: a full-screen program without a session record (htop, vim,
  // lazygit) scrolls itself, like a mouse wheel in any terminal. A wrapped
  // screen taller than the viewport scrolls locally first; only travel past
  // its edge goes to the program, one wheel unit per request.
  const programTouch = Platform.OS !== 'web' && !desktop && !readOnly && active && !toolsOpen && !selection && applicationScroll?.record === false;
  const sendProgramTravel = (pixels: number) => {
    const range = Math.max(scrollRange.current, lines.length * lineHeight - viewportHeight, 0);
    const travel = programDragTravel(pixels, lastFromBottom.current, range);
    if (!travel) return;
    const next = programScrollUnits(touchCarry.current, travel, lineHeight * PROGRAM_ROWS_PER_UNIT);
    touchCarry.current = next.carry;
    if (next.units) session.scrollApplication(next.units, { batch: 1, maxQueued: PROGRAM_TOUCH_MAX_QUEUED });
  };
  const programPan = usePanGesture({
    runOnJS: true,
    enabled: programTouch,
    maxPointers: 1,
    activeOffsetY: [-6, 6],
    failOffsetX: [-24, 24],
    simultaneousWith: nativeScroll,
    onActivate: () => {
      touchCarry.current = 0;
      // A new touch drops unsent momentum and clears a failed step ("请再次滑动重试").
      session.stopApplicationScroll(true);
    },
    // Finger down (positive) reveals older output, as the wheel does.
    onUpdate: (event) => sendProgramTravel(event.changeY),
    onDeactivate: (event) => { if (!event.canceled) sendProgramTravel(programFlingTravel(event.velocityY, viewportHeight)); },
  });
  // A long press selects text. The selection is drawn over the lines, never
  // by redrawing them: a line redrawn under a held press kept that press
  // open and swallowed the next tap (on 取消, say). The long press leaves the
  // line's press alone (cancelling it could reach the next touch instead);
  // that press ends as a tap on the line, which `tap` ignores.
  const longPress = useLongPressGesture({
    runOnJS: true,
    enabled: nativeSelect,
    minDuration: 450,
    maxDistance: 10,
    cancelsJSResponder: false,
    simultaneousWith: nativeScroll,
    onActivate: (event) => {
      longPressing.current = true;
      longPressHandler.current(event.x, event.y);
    },
    onFinalize: () => {
      if (longPressing.current) longPressEnded.current = Date.now();
      longPressing.current = false;
    },
  });
  const viewportGesture = useSimultaneousGestures(pinch, programPan, longPress);
  const flashProgramNotice = (text: string) => {
    setProgramNotice(text);
    if (programNoticeTimer.current) clearTimeout(programNoticeTimer.current);
    programNoticeTimer.current = setTimeout(() => setProgramNotice(null), 3000);
  };

  const onLayout = (event: LayoutChangeEvent) => {
    lastViewport.width = event.nativeEvent.layout.width;
    setWidth(event.nativeEvent.layout.width);
  };
  const onViewportLayout = (event: LayoutChangeEvent) => {
    lastViewport.height = event.nativeEvent.layout.height;
    setViewportHeight(event.nativeEvent.layout.height);
  };

  const beginDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    dragging.current = true;
    requestedOffset.current = null;
    if (toolsOpen || state.restoringReading) return;
    void session.inspectScrollMode();
    const program = session.getState().applicationScroll;
    if (program) {
      // Reading the record changes nothing on the computer, so read-only viewers can too.
      if (program.record !== false) { session.startApplicationHistory(); retryApplicationHistory(); ensureHistoryRunway(); }
      else if (readOnly && compact) flashProgramNotice('只读：不能滚动这个程序');
      return;
    }
    if (!session.getState().browse) {
      shortHistory.current = true;
      session.startBrowsing();
    }
    ensureHistoryRunway();
    const { contentSize, layoutMeasurement } = event.nativeEvent;
    // A short visible screen has no scroll range yet. Pulling it must still
    // request scrollback instead of requiring an offset the list cannot reach.
    if (contentSize.height <= layoutMeasurement.height + lineHeight) {
      shortHistory.current = true;
      session.startBrowsing();
      void session.loadOlder();
    }
  };

  // "请再次滑动重试": a new gesture retries a failed program-history step.
  const retryApplicationHistory = () => {
    const current = session.getState().browse;
    if (current?.kind === 'application' && current.error && !current.loading) void session.loadOlder({ retry: true });
  };

  const ensureHistoryRunway = useCallback(() => {
    const current = session.getState();
    if (toolsOpen || !active || current.restoringReading || !current.browse
      || (current.applicationScroll && current.browse.kind !== 'application')) return;
    const range = Math.max(scrollRange.current, lines.length * lineHeight - viewportHeight);
    const distance = range - Math.max(0, lastFromBottom.current);
    if (distance < Math.max(viewportHeight * 6, historyRunway.current)) void session.loadOlder();
  }, [session, toolsOpen, active, viewportHeight, lines.length, lineHeight]);
  useEffect(ensureHistoryRunway, [ensureHistoryRunway, rows, olderRows]);

  /** The web's stand-in for drag-end and momentum-end events. */
  const scheduleScrollEnd = () => {
    if (Platform.OS !== 'web') return;
    if (scrollEndTimer.current) clearTimeout(scrollEndTimer.current);
    scrollEndTimer.current = setTimeout(() => {
      scrollEndTimer.current = null;
      // A wheel gesture ends on its own (`end` below).
      if (!wheeling.current) settleRef.current();
    }, WEB_SCROLL_END_MS);
  };

  /** Every scroll event, and the drag and momentum ends that carry the final offset. */
  const noteOffset = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffset.current = event.nativeEvent.contentOffset.y;
    if (selectionRef.current) selectionLayer.current?.sync(scrollOffset.current, terminalWrap ? 0 : horizontalOffset.current);
  };
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollRange.current = Math.max(0, event.nativeEvent.contentSize.height - event.nativeEvent.layoutMeasurement.height);
    noteOffset(event);
    scheduleScrollEnd();
    if (session.getState().applicationScroll && session.getState().browse?.kind !== 'application' && !toolsOpen) {
      lastFromBottom.current = event.nativeEvent.contentOffset.y;
      return;
    }
    if (toolsOpen || state.restoringReading || laidOut.current !== layoutKey) return;
    if (state.restoredReading && restored.current !== state.restoredReading) return;
    const { contentOffset } = event.nativeEvent;
    const fromBottom = contentOffset.y;
    const now = Date.now(), sample = lastScrollSample.current;
    if (sample.at && now > sample.at && fromBottom > sample.offset) {
      const speed = (fromBottom - sample.offset) / (now - sample.at);
      historyRunway.current = Math.min(viewportHeight * 24, speed * 1800);
    }
    lastScrollSample.current = { at: now, offset: fromBottom };
    if (requestedOffset.current !== null) {
      // Native layout can emit a temporary zero before applying scrollToOffset.
      // That is not a user's return to the live edge.
      if (Math.abs(fromBottom - requestedOffset.current) > lineHeight) return;
      requestedOffset.current = null;
    }
    lastFromBottom.current = fromBottom;
    if (fromBottom > 2) {
      shortHistory.current = false;
      const line = lines[Math.max(0, Math.min(lines.length - 1, Math.round(fromBottom / lineHeight)))];
      if (line) viewPosition.current = makeReadingPosition(allRows, line, horizontalOffset.current / (size * MONO_ADVANCE_EM));
    }
    if (!browse && fromBottom > lineHeight * 2) {
      session.startBrowsing();
      const line = lines[Math.max(0, Math.min(lines.length - 1, Math.round(fromBottom / lineHeight)))];
      if (line) session.rememberReading(makeReadingPosition(allRows, line));
      ensureHistoryRunway();
      return;
    }
    // At the bottom, history ends when the gesture does (`settle`): an
    // overshoot that turns back keeps the pages already loaded.
    if (browse && fromBottom > 2) ensureHistoryRunway();
  };

  const jumpToLive = () => {
    shortHistory.current = false;
    requestedOffset.current = null;
    viewPosition.current = null;
    savedPosition.current = null;
    lastFromBottom.current = 0;
    list.current?.scrollToOffset({ offset: 0, animated: false });
    session.resumeLive();
  };

  /**
   * A drag, fling or wheel gesture ended. Ending at the bottom returns to the
   * live screen; anywhere else the place is remembered. Replacing or
   * retrying a snapshot can reset the offset to zero without a gesture, which
   * is not an instruction to leave history.
   */
  const settle = () => {
    const gesture = dragging.current;
    dragging.current = false;
    const current = session.getState();
    // A selection keeps the screen frozen until it ends, even back at the bottom.
    if (gesture && current.browse && !shortHistory.current && !current.restoringReading && !toolsOpen && !findOpen && !selectionRef.current && lastFromBottom.current <= 2) {
      jumpToLive();
      return;
    }
    savePosition();
  };
  useLayoutEffect(() => { settleRef.current = settle; });

  /** A program without a session record scrolls itself, as in any terminal. */
  const moveApplication = (lines: number) => session.scrollApplication(lines);
  const passWheel = (pixels: number) => {
    // About one wheel unit (three of the program's rows) per three rows of wheel travel.
    const next = programScrollUnits(wheelCarry.current, pixels, lineHeight * PROGRAM_ROWS_PER_UNIT);
    wheelCarry.current = next.carry;
    if (next.units) moveApplication(next.units);
  };

  const reachedHistoryEdge = () => {
    const current = session.getState();
    if (toolsOpen || current.restoringReading || !current.browse) return;
    void session.loadOlder();
  };

  useTerminalCopy(list, active);
  useTerminalWheel(list, {
    enabled: active && !toolsOpen && !state.restoringReading,
    lineHeight, pageHeight: viewportHeight,
    move: pixels => {
      const current = session.getState();
      if (!wheeling.current) {
        wheeling.current = true;
        // As a drag does: a program may have started or quit since the last check.
        void session.inspectScrollMode();
        if (pixels > 0) retryApplicationHistory();
      }
      // A program screen frozen for the find bar scrolls here, not in the program.
      if (current.applicationScroll?.record === false && !(findOpen && current.browse)) { if (!readOnly) passWheel(pixels); return; }
      dragging.current = true;
      requestedOffset.current = null;
      // Heading back down: a return to the bottom leaves history even on a screen too short to scroll.
      if (pixels < 0) shortHistory.current = false;
      if (pixels > 0 && !current.browse) {
        shortHistory.current = true;
        if (current.applicationScroll) session.startApplicationHistory();
        else session.startBrowsing();
      }
      // Wheel events also arrive when the screen is too short to scroll.
      // Explicitly enter history so loading does not depend on a scroll event.
      if (pixels > 0) ensureHistoryRunway();
      const range = Math.max(scrollRange.current, lines.length * lineHeight - viewportHeight, 0);
      const offset = Math.max(0, Math.min(range, lastFromBottom.current + pixels));
      lastFromBottom.current = offset;
      if (offset > 2) shortHistory.current = false;
      list.current?.scrollToOffset({ offset, animated: false });
    },
    end: () => { wheeling.current = false; settle(); },
  });

  /** "… 还有 N 行，点按展开" under a shortened tool output in record history. */
  const expanderFor = (line: PositionedLine) => {
    const expandable = browse?.expandable;
    if (!expandable?.size) return undefined;
    const id = expandable.get(allRows.length - 1 - line.rowFromBottom);
    if (!id) return undefined;
    let handler = expanders.current.get(id);
    if (!handler) {
      // As `tap`: not the end of a long press, and a tap with text selected only ends the selection.
      handler = () => {
        if (longPressing.current || Date.now() - longPressEnded.current < LONG_PRESS_TAP_GUARD_MS) return;
        if (endSelectionRef.current) endSelectionRef.current();
        else session.expandRecordItem(id);
      };
      expanders.current.set(id, handler);
    }
    return handler;
  };

  /** Freezes what is searched; returns whether the live screen was showing. */
  const freezeForSearch = () => {
    const current = session.getState();
    const live = !current.browse;
    // A full-screen program's whole conversation is searchable from its record.
    if (current.applicationScroll && current.applicationScroll.record !== false) {
      session.startApplicationHistory();
      void session.loadWholeRecord();
    } else session.startBrowsing({ freezeApplication: true });
    return live;
  };
  const closeFind = () => {
    setFindOpen(false);
    // Opened on the live screen and left there: live again. A match further up
    // stays in view, except on a program that scrolls itself: its wheel goes
    // back to the program.
    if (wasLiveBeforeFind.current && (lastFromBottom.current <= 2 || session.getState().applicationScroll?.record === false)) jumpToLive();
    onFindClosed?.();
  };
  const openOutput = () => {
    if (findOpen) closeFind();
    wasLiveBeforeTools.current = freezeForSearch();
    setToolsOpen(true);
  };
  const openFind = () => {
    if (!findOpen) {
      wasLiveBeforeFind.current = freezeForSearch();
      revealedMatch.current = '';
      setFindStep(0);
      setFindOpen(true);
    }
    setFindFocus((count) => count + 1);
  };
  const openTools = () => (inlineFind ? openFind() : openOutput());
  useImperativeHandle(ref, () => ({ openTools, openOutput }));

  // Selection: a long press on a line selects the word under it and freezes
  // the screen, as reading history does, so live output cannot move the
  // text. The handles change it; 复制 copies it as the computer's rows.
  /** Where each cell of a line is drawn: points per cell. */
  const drawn = (line: PositionedLine) => drawnWidths(cellTexts(line.plain), size, MONO_ADVANCE_EM);
  const stopAutoScroll = () => {
    if (autoScroll.current) clearInterval(autoScroll.current);
    autoScroll.current = null;
  };
  const clearSelection = () => {
    stopAutoScroll();
    dragPoint.current = null;
    endSelectionRef.current = null;
    selectionRef.current = null;
    setStoredSelection(null);
  };
  const endSelection = () => {
    if (!selectionRef.current) return;
    clearSelection();
    // As closing the find bar: opened on the live screen and left there, live again.
    if (wasLiveBeforeSelect.current && session.getState().browse && (lastFromBottom.current <= 2 || session.getState().applicationScroll?.record === false)) jumpToLive();
    else savePosition();
    wasLiveBeforeSelect.current = false;
  };
  const choose = (next: TerminalSelection) => {
    endSelectionRef.current = endSelection;
    selectionRef.current = next;
    setStoredSelection({ selection: next, key: selectionScope, session, frozen: session.getState().browse?.frozenRows ?? null });
  };
  /** The line at height `y` in the viewport and its index, or null above or below the text. */
  const lineAt = (y: number) => {
    const index = Math.floor((viewportHeight - y + scrollOffset.current - LIST_BOTTOM_PADDING) / lineHeight);
    return lineHeight > 0 && index >= 0 && index < lines.length ? lines[index] : null;
  };
  /** Points from the left of the text to `x` in the viewport. */
  const textX = (x: number) => x + (terminalWrap ? 0 : horizontalOffset.current) - SIDE_PADDING;
  const startSelection = (x: number, y: number) => {
    // The press-in of this touch (a fling stopped by the touch gives none).
    const pressed = pressedLine.current && Date.now() - pressedLine.current.at < PRESSED_LINE_MS ? pressedLine.current : null;
    const line = pressed?.line ?? lineAt(y);
    const range = line ? wordAt(line, cellAtColumn(drawn(line), pressed ? pressed.x : textX(x))) : null;
    if (!line || !range) return;
    if (!selectionRef.current) wasLiveBeforeSelect.current = !session.getState().browse;
    session.stopApplicationScroll();
    session.startBrowsing({ freezeApplication: true });
    const at = (cell: number): SelectionPoint => ({ row: line.rowFromBottom, segment: line.segmentFromBottom, cell });
    choose({ start: at(range[0]), end: at(range[1]) });
    void Haptics.selectionAsync().catch(() => undefined);
  };

  /** The place between characters at (x, y) in the viewport; above or below the text, its first or last line. */
  const pointAt = (x: number, y: number): SelectionPoint | null => {
    if (!lines.length || lineHeight <= 0) return null;
    const fromBottom = viewportHeight - y + scrollOffset.current - LIST_BOTTOM_PADDING;
    const line = lines[Math.max(0, Math.min(lines.length - 1, Math.floor(fromBottom / lineHeight)))];
    return { row: line.rowFromBottom, segment: line.segmentFromBottom, cell: boundaryAtColumn(drawn(line), textX(x)) };
  };
  /** How hard a held handle pulls the list: positive at the top edge (older text), negative at the bottom. */
  const edgePull = (y: number) => {
    const edge = Math.min(48, viewportHeight / 4);
    if (y < edge) return Math.min(1, (edge - y) / edge);
    if (y > viewportHeight - edge) return -Math.min(1, (y - (viewportHeight - edge)) / edge);
    return 0;
  };
  const dragHandle = (handle: SelectionHandle, x: number, y: number) => {
    const current = selectionRef.current;
    if (!current) return;
    if (!dragPoint.current) movingEnd.current = handle;
    dragPoint.current = { x, y };
    const point = pointAt(x, y);
    const fixed = movingEnd.current === 'start' ? current.end : current.start;
    if (point && comparePoints(point, fixed) !== 0) {
      // Dragged past the other end: the ends swap.
      movingEnd.current = comparePoints(point, fixed) < 0 ? 'start' : 'end';
      const next = orderedSelection(point, fixed);
      if (comparePoints(next.start, current.start) !== 0 || comparePoints(next.end, current.end) !== 0) choose(next);
    }
    // Held near the top or bottom edge, the list keeps moving, as in text views.
    if (!edgePull(y)) stopAutoScroll();
    else if (!autoScroll.current) autoScroll.current = setInterval(() => autoScrollStep.current(), AUTO_SCROLL_MS);
  };
  const stepAutoScroll = () => {
    const point = dragPoint.current;
    const pull = point && selectionRef.current ? edgePull(point.y) : 0;
    if (!point || !pull) { stopAutoScroll(); return; }
    const range = Math.max(scrollRange.current, lines.length * lineHeight - viewportHeight, 0);
    const offset = Math.max(0, Math.min(range, scrollOffset.current + pull * lineHeight));
    if (offset === scrollOffset.current) return;
    scrollOffset.current = offset;
    lastFromBottom.current = offset;
    requestedOffset.current = null;
    list.current?.scrollToOffset({ offset, animated: false });
    selectionLayer.current?.sync(offset, terminalWrap ? 0 : horizontalOffset.current);
    dragHandle(movingEnd.current, point.x, point.y);
    if (pull > 0) ensureHistoryRunway();
  };
  // A selection that shows (or shows again) starts its layer at the list's offset.
  useLayoutEffect(() => {
    if (selection) selectionLayer.current?.sync(scrollOffset.current, terminalWrap ? 0 : horizontalOffset.current);
  }, [selection, terminalWrap]);
  useLayoutEffect(() => {
    selectionRef.current = selection;
    autoScrollStep.current = stepAutoScroll;
    longPressHandler.current = startSelection;
    // Taps end the selection through the newest closure.
    endSelectionRef.current = selectionRef.current ? endSelection : null;
  });
  const dragEnded = () => {
    stopAutoScroll();
    dragPoint.current = null;
  };
  const selectAll = () => {
    if (!lines.length) return;
    const top = lines[lines.length - 1], bottom = lines[0];
    choose({ start: { row: top.rowFromBottom, segment: top.segmentFromBottom, cell: 0 }, end: { row: bottom.rowFromBottom, segment: bottom.segmentFromBottom, cell: cellTexts(bottom.plain).length } });
  };
  const flashCopyNotice = (text: string) => {
    setCopyNotice(text);
    if (copyNoticeTimer.current) clearTimeout(copyNoticeTimer.current);
    copyNoticeTimer.current = setTimeout(() => setCopyNotice(null), 1600);
  };
  const copySelection = () => {
    const current = selectionRef.current;
    if (!current) return;
    const text = selectionText(lines, allRows, current);
    endSelection();
    if (!text.trim()) { flashCopyNotice('没有选中文字'); return; }
    // A selection ending at the start of the next line ends in a line break, not another line.
    const count = text.replace(/\n$/, '').split('\n').length;
    void Clipboard.setStringAsync(text)
      .then((ok) => flashCopyNotice(ok ? (count > 1 ? `已复制 ${count} 行` : '已复制') : '复制失败'))
      .catch(() => flashCopyNotice('复制失败'));
  };
  const selectedImagePath = useMemo(() => {
    if (!selection || !imageCtx) return null;
    const raw = selectionText(lines, allRows, selection).trim().replace(/^(['"`])(.*)\1$/, '$2');
    if (!raw || raw.includes('\n')) return null;
    if ((raw.startsWith('/') || raw.startsWith('~/') || raw.startsWith('./') || raw.startsWith('../')) && isImagePath(raw)) return raw;
    const parsed = asPath(raw);
    return parsed && isImagePath(parsed) ? parsed : null;
  }, [selection, imageCtx, lines, allRows]);
  const previewSelectedImage = () => {
    if (!selectedImagePath || !imageCtx) return;
    const path = selectedImagePath;
    endSelection();
    imageCtx.openPath(path, fileName(path));
  };
  const hasInlineGraphics = useMemo(
    () => Boolean(compact && !desktop && imageCtx && gridPlacements.length === 0 && hasTerminalInlineGraphics(rows)),
    [compact, desktop, imageCtx, gridPlacements.length, rows],
  );
  useEffect(() => () => {
    if (autoScroll.current) clearInterval(autoScroll.current);
    if (copyNoticeTimer.current) clearTimeout(copyNoticeTimer.current);
  }, []);

  // Desktop: the mouse selects (terminalMouseSelect). A drag freezes the
  // screen as a long press does; ⌘C copies the rows; a click elsewhere,
  // typing or Esc ends it. Double click: a word; triple click: the row.
  const mouseSelect = Platform.OS === 'web' && !nativeSelect;
  const mouse = useRef({ lines, allRows, session, choose, endSelection, flash: flashCopyNotice, lineHeight });
  // The handlers below read the newest of these, set after each render.
  useLayoutEffect(() => { mouse.current = { lines, allRows, session, choose, endSelection, flash: flashCopyNotice, lineHeight }; });
  useEffect(() => {
    if (!mouseSelect || typeof document === 'undefined') return;
    const node = () => list.current?.getScrollableNode() as Element | undefined;
    const lineOf = (element: Element) => mouse.current.lines.find((line) => String(line.rowFromBottom) === element.getAttribute('data-terminal-row')
      && String(line.segmentFromBottom) === element.getAttribute('data-terminal-segment')) ?? null;
    /** The place between characters under (x, y); beside or past the lines, the nearest line's start or end. */
    const pointAt = (x: number, y: number): SelectionPoint | null => {
      const root = node();
      if (!root) return null;
      let element = document.elementFromPoint(x, y)?.closest('[data-terminal-line]') ?? null;
      if (!element || !root.contains(element)) {
        let best: { element: Element; distance: number } | null = null;
        for (const candidate of Array.from(root.querySelectorAll('[data-terminal-line]'))) {
          const box = candidate.getBoundingClientRect();
          const distance = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
          if (!best || distance < best.distance) best = { element: candidate, distance };
        }
        element = best?.element ?? null;
      }
      const line = element ? lineOf(element) : null;
      if (!element || !line) return null;
      const box = element.getBoundingClientRect();
      const inside = Math.max(box.top + 1, Math.min(box.bottom - 1, y));
      const caret = (document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }).caretRangeFromPoint?.(x, inside);
      const offset = caret && element.contains(caret.startContainer) ? textOffset(element, caret.startContainer, caret.startOffset)
        : x <= box.left ? 0 : (element.textContent ?? '').length;
      return { row: line.rowFromBottom, segment: line.segmentFromBottom, cell: cellOfOffset(line, offset) };
    };
    const freeze = () => {
      const { session: current } = mouse.current;
      if (!selectionRef.current) wasLiveBeforeSelect.current = !current.getState().browse;
      current.stopApplicationScroll();
      current.startBrowsing({ freezeApplication: true });
    };
    let anchor: SelectionPoint | null = null, dragged = false, pointer = { x: 0, y: 0 };
    let edgeTimer: ReturnType<typeof setInterval> | null = null;
    const stopEdge = () => { if (edgeTimer) clearInterval(edgeTimer); edgeTimer = null; };
    const extend = () => {
      const focus = pointAt(pointer.x, pointer.y);
      if (!anchor || !focus || comparePoints(anchor, focus) === 0) return;
      if (!dragged) { dragged = true; freeze(); }
      mouse.current.choose(orderedSelection(anchor, focus));
    };
    // Held above or below the text, the list keeps moving toward older or newer lines.
    const edgeStep = () => {
      const root = node();
      if (!root || !anchor) { stopEdge(); return; }
      const box = root.getBoundingClientRect();
      const pull = pointer.y < box.top ? 1 : pointer.y > box.bottom ? -1 : 0;
      if (!pull) { stopEdge(); return; }
      const offset = Math.max(0, scrollOffset.current + pull * mouse.current.lineHeight * 2);
      if (offset !== scrollOffset.current) {
        scrollOffset.current = offset; lastFromBottom.current = offset; requestedOffset.current = null;
        list.current?.scrollToOffset({ offset, animated: false });
      }
      extend();
    };
    const down = (event: MouseEvent) => {
      const root = node();
      const target = event.target as Element | null;
      if (event.button !== 0 || event.metaKey || !root || !target || !root.contains(target)) return;
      const point = pointAt(event.clientX, event.clientY);
      if (!point) return;
      // The browser's own selection would follow the document, upside down: never started.
      event.preventDefault();
      swallowTap.current = false;
      pointer = { x: event.clientX, y: event.clientY };
      dragged = false;
      if (event.detail >= 2) {
        const line = mouse.current.lines.find((l) => l.rowFromBottom === point.row && l.segmentFromBottom === point.segment);
        const rowLines = mouse.current.lines.filter((l) => l.rowFromBottom === point.row);
        const range = event.detail === 2 && line ? wordAt(line, Math.min(point.cell, Math.max(0, cellTexts(line.plain).length - 1))) : null;
        const top = rowLines.reduce((a, b) => (b.segmentFromBottom > a.segmentFromBottom ? b : a), rowLines[0]);
        const selection: TerminalSelection | null = range ? { start: { ...point, cell: range[0] }, end: { ...point, cell: range[1] } }
          : event.detail >= 3 && top ? { start: { row: point.row, segment: top.segmentFromBottom, cell: 0 }, end: { row: point.row, segment: 0, cell: cellTexts(rowLines.find((l) => l.segmentFromBottom === 0)?.plain ?? '').length } } : null;
        if (selection) { freeze(); mouse.current.choose(selection); swallowTap.current = true; }
        anchor = null;
        return;
      }
      anchor = point;
    };
    const move = (event: MouseEvent) => {
      if (!anchor || !(event.buttons & 1)) return;
      pointer = { x: event.clientX, y: event.clientY };
      extend();
      const box = node()?.getBoundingClientRect();
      if (box && (pointer.y < box.top || pointer.y > box.bottom)) { if (!edgeTimer) edgeTimer = setInterval(edgeStep, 50); } else stopEdge();
    };
    const up = () => {
      stopEdge();
      if (anchor && dragged) swallowTap.current = true; // The click after a drag does not end it.
      anchor = null;
    };
    /** The selection as text, or null when there is none to copy here. */
    const selected = () => {
      const current = selectionRef.current;
      if (!current) return null;
      // A selection inside the input box is the input's to copy.
      const active = document.activeElement as HTMLInputElement | null;
      if (active && typeof active.selectionStart === 'number' && active.selectionStart !== active.selectionEnd) return null;
      return selectionText(mouse.current.lines, mouse.current.allRows, current);
    };
    const key = (event: KeyboardEvent) => {
      if (!selectionRef.current) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); mouse.current.endSelection(); return; }
      if (!(event.metaKey && (event.key === 'c' || event.key === 'C'))) return;
      const text = selected();
      if (text === null) return;
      event.preventDefault(); event.stopPropagation();
      const count = text.replace(/\n$/, '').split('\n').length;
      void Clipboard.setStringAsync(text).then((ok) => mouse.current.flash(ok ? (count > 1 ? `已复制 ${count} 行` : '已复制') : '复制失败')).catch(() => mouse.current.flash('复制失败'));
    };
    const copy = (event: ClipboardEvent) => {
      const text = selected();
      if (text === null || !event.clipboardData) return;
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
    };
    document.addEventListener('mousedown', down, true);
    document.addEventListener('mousemove', move, true);
    document.addEventListener('mouseup', up, true);
    window.addEventListener('keydown', key, true);
    document.addEventListener('copy', copy, true);
    return () => {
      stopEdge();
      document.removeEventListener('mousedown', down, true);
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseup', up, true);
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('copy', copy, true);
    };
  }, [mouseSelect]);
  // Drawn on the lines on screen, again as the list scrolls or redraws; cleared only when it ends (no flicker while dragging).
  const paintSelectionRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!mouseSelect || typeof document === 'undefined' || typeof MutationObserver === 'undefined' || typeof requestAnimationFrame === 'undefined') return;
    const root = list.current?.getScrollableNode() as Element | undefined;
    if (!root || typeof root.querySelectorAll !== 'function') return;
    let frame = 0, painted = false;
    const paint = () => {
      if (!selectionRef.current && !painted) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const current = selectionRef.current;
        const ranges: Range[] = [];
        if (current) {
          for (const element of Array.from(root.querySelectorAll('[data-terminal-line]'))) {
            const line = mouse.current.lines.find((l) => String(l.rowFromBottom) === element.getAttribute('data-terminal-row') && String(l.segmentFromBottom) === element.getAttribute('data-terminal-segment'));
            const cells = line ? selectedCells(line, current) : null;
            const range = line && cells ? rangeIn(element, offsetOfCell(line, cells[0]), offsetOfCell(line, cells[1])) : null;
            if (range) ranges.push(range);
          }
        }
        paintSelection(ranges);
        painted = ranges.length > 0;
      });
    };
    paintSelectionRef.current = paint;
    const observer = new MutationObserver(paint);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    root.addEventListener('scroll', paint, { passive: true });
    window.addEventListener('resize', paint);
    return () => {
      cancelAnimationFrame(frame); observer.disconnect(); root.removeEventListener('scroll', paint); window.removeEventListener('resize', paint);
      paintSelectionRef.current = () => {};
      paintSelection([]);
    };
  }, [mouseSelect, terminalWrap]);
  useEffect(() => { paintSelectionRef.current(); }, [selection, lines]);
  const selectionLine = (point: SelectionPoint) => {
    const first = firstLineOfRow(lines, point.row);
    const index = first < 0 ? -1 : first + point.segment - lines[first].segmentFromBottom;
    return index >= 0 && index < lines.length && lines[index].rowFromBottom === point.row && lines[index].segmentFromBottom === point.segment ? index : -1;
  };
  let geometry: SelectionGeometry | null = null;
  if (selection) {
    const startIndex = selectionLine(selection.start), endIndex = selectionLine(selection.end);
    if (startIndex >= 0 && endIndex >= 0) {
      geometry = {
        startIndex, endIndex,
        startX: columnOfCell(drawn(lines[startIndex]), selection.start.cell),
        endX: columnOfCell(drawn(lines[endIndex]), selection.end.cell),
      };
    }
  }
  /** How far a line's text reaches, in points: a fully selected line is highlighted that far. */
  const lineWidth = (index: number) => (index >= 0 && index < lines.length ? drawn(lines[index]).reduce((sum, width) => sum + width, 0) : 0);

  // Matches: logical rows, newest first. Each match's lines are marked in the list.
  const needle = findOpen ? findNeedle(findQuery) : '';
  const searching = needle !== '';
  const plainRows = useMemo(() => (searching ? plainTerminalRows(allRows) : null), [searching, allRows]);
  const hits = useMemo(() => (plainRows ? matchingRows(plainRows, needle) : []), [plainRows, needle]);
  const hitRows = useMemo(() => new Set(hits.map((row) => allRows.length - 1 - row)), [hits, allRows.length]);
  const findCurrent = hits.length ? hits.length - 1 - (((findStep % hits.length) + hits.length) % hits.length) : -1;
  const currentMatchRow = findCurrent >= 0 ? hits[findCurrent] : -1;
  const currentMatchFromBottom = currentMatchRow >= 0 ? allRows.length - 1 - currentMatchRow : -1;
  useEffect(() => {
    if (!findOpen || currentMatchFromBottom < 0 || viewportHeight <= 0) return;
    const key = `${needle}#${currentMatchFromBottom}#${findStep}`;
    const index = firstLineOfRow(lines, currentMatchFromBottom);
    if (revealedMatch.current === key || index < 0) return;
    revealedMatch.current = key;
    // Centred, unless already clear of the find bar.
    const top = index * lineHeight, from = lastFromBottom.current;
    if (top < from || top + lineHeight > from + viewportHeight - FIND_BAR_CLEARANCE) {
      const range = Math.max(scrollRange.current, lines.length * lineHeight - viewportHeight, 0);
      const offset = Math.max(0, Math.min(range, top - (viewportHeight - lineHeight) / 2));
      lastFromBottom.current = offset;
      requestedOffset.current = offset;
      list.current?.scrollToOffset({ offset, animated: false });
    }
    if (!terminalWrap && plainRows) {
      // Unwrapped: also bring the match's column into view.
      const at = findRanges(plainRows[currentMatchRow], needle)[0]?.[0] ?? 0;
      const cell = size * MONO_ADVANCE_EM;
      const x = Array.from(plainRows[currentMatchRow].slice(0, at)).reduce((cells, char) => cells + codePointWidth(char.codePointAt(0)!), 0) * cell;
      const shown = horizontalOffset.current;
      if (x < shown || x + needle.length * cell > shown + width - SIDE_PADDING * 2) {
        const left = Math.max(0, x - width / 3);
        horizontalOffset.current = left;
        horizontal.current?.scrollTo({ x: left, animated: false });
      }
    }
  }, [findOpen, needle, findStep, currentMatchFromBottom, currentMatchRow, lines, lineHeight, viewportHeight, terminalWrap, plainRows, size, width]);

  // Desktop: rows above the terminal, the history row always there so the
  // terminal does not resize when browsing starts. Phone: one floating stack
  // at the bottom left, shown only while there is something to say; so is the
  // desktop window, whose header holds the tools.
  const floating = compact || toolsInHeader;
  // A selection freezes the screen as browsing does, without its status or 回到底部.
  const historyStatus = !floating || (browse && !selection);
  const statusText = floating ? styles.floatingStatusText : styles.historyStatusText;
  // Phones: ↑↓ float at the right edge, away from a program's bottom-left
  // mode line; dragging the terminal does the same.
  const programButtons = applicationScroll?.record === false && !readOnly;
  // Scrollback that ended early, on a terminal whose session record holds more.
  const recordInstead = browse && recordAfterScrollback(state) ? browse : null;
  const status = <>
    {state.restoringReading || state.readingNotice ? <Text style={[styles.readingNotice, floating && styles.floatingNotice]}>{state.restoringReading ? '正在恢复上次阅读的位置…' : state.readingNotice}</Text> : null}
    {applicationScroll?.record === false && !floating ? <View testID="terminal-application-scroll" style={styles.historyStatus}>
      <Text style={statusText}>{readOnly ? '这个程序的滚动需要终端控制权限' : '滚轮直接滚动程序（没有可读取的会话记录）'}</Text>
      {programButtons ? <>
        <Pressable testID="terminal-application-older" style={styles.historyLoad} hitSlop={LOAD_SLOP} onPress={() => moveApplication(3)} accessibilityRole="button" accessibilityLabel="查看程序内更早的历史"><Text style={styles.historyLoadText}>↑</Text></Pressable>
        <Pressable testID="terminal-application-newer" style={styles.historyLoad} hitSlop={LOAD_SLOP} onPress={() => moveApplication(-3)} accessibilityRole="button" accessibilityLabel="查看程序内更近的历史"><Text style={styles.historyLoadText}>↓</Text></Pressable>
      </> : null}
    </View> : null}
    {floating && programNotice ? <Text testID="terminal-program-notice" style={[styles.readingNotice, styles.floatingNotice]}>{programNotice}</Text> : null}
    {applicationScroll?.error ? <Text style={[styles.historyRetry, styles.edgeError, floating && styles.floatingNotice]}>{applicationScroll.error} · 请再次滑动重试</Text> : null}
    {applicationScroll?.record !== false && historyStatus ? <View testID={browse ? 'terminal-history-status' : undefined} style={[styles.historyStatus, floating ? styles.floatingStatus : styles.stableHistoryStatus]}>
      <Text style={statusText}>
        {!browse ? (applicationScroll ? '向上滑动查看会话记录' : '向上滑动查看历史')
          : browse.kind === 'application' ? `已读取会话记录 ${browse.olderRows.length} 行${browse.exhausted ? ' · 已到会话开头' : ''}`
          : browse.exhausted && browse.olderRows.length === 0
          ? `电脑只返回当前 ${browse.frozenRows.length} 行，未提供更早历史`
          : `已加载 ${browse.olderRows.length} 行历史${browse.exhausted ? ' · 已到本次起点' : ''}`}
      </Text>
      {browse && !browse.exhausted ? <Pressable testID="terminal-history-load" disabled={browse.loading || state.restoringReading}
        style={styles.historyLoad} hitSlop={LOAD_SLOP} onPress={() => void session.loadOlder({ retry: Boolean(browse.error) })} accessibilityRole="button">
        <Text style={styles.historyLoadText}>{browse.restartRequired ? '重新加载' : '加载更早'}</Text>
      </Pressable> : null}
      {recordInstead ? <Pressable testID="terminal-history-record" disabled={recordInstead.loading || state.restoringReading}
        style={styles.historyLoad} hitSlop={LOAD_SLOP} onPress={() => void session.browseRecord()} accessibilityRole="button" accessibilityLabel="查看这个终端的完整会话记录">
        <Text style={styles.historyLoadText}>会话记录</Text>
      </Pressable> : null}
    </View> : null}
    {browse?.error ? <Pressable testID="terminal-history-retry" style={[styles.historyRetry, floating && styles.floatingNotice]} hitSlop={LOAD_SLOP} onPress={() => void session.loadOlder({ retry: true })} accessibilityRole="button">
      <Text style={styles.edgeError}>{browse.error} · {browse.restartRequired ? '重新加载历史' : '重试'}</Text>
    </Pressable> : null}
  </>;

  const openInlineTarget = useCallback((target: InlineOpenTarget) => {
    if (swallowTap.current) { swallowTap.current = false; return; }
    if (longPressing.current || Date.now() - longPressEnded.current < LONG_PRESS_TAP_GUARD_MS) return;
    if (endSelectionRef.current) { endSelectionRef.current(); return; }
    if (!imageCtx) { tapRef.current(); return; }
    if (target.path) imageCtx.openPath(target.path, target.label);
    else if (target.uri) imageCtx.openUri(target.uri, target.label);
  }, [imageCtx]);

  // Unchanged lines keep their object, key and props, so a screen diff only redraws the lines it changed.
  const renderLine = ({ item }: { item: PositionedLine }) => {
    const slot = inlineSlots.size ? inlineSlots.get(positionedLineKey(item)) : undefined;
    if (item.segmentFromBottom < 0) {
      return (
        <Pressable
          testID={slot?.render ? `terminal-inline-card-row-${slot.render.label}` : undefined}
          onPress={slot ? () => openInlineTarget(slot.open) : tap}
          style={[styles.inlineSlotRow, { height: lineHeight }, slot?.render ? styles.inlineSlotAnchor : null]}
          accessibilityRole={slot ? 'imagebutton' : undefined}
          accessibilityLabel={slot?.render ? `查看图片 ${slot.render.label}` : undefined}
        >
          {slot?.render ? (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: slot.render.topPx,
                left: slot.render.leftPx,
                width: slot.render.widthPx,
                height: slot.render.heightPx,
              }}
            >
              <TerminalInlineImage
                slotKey={slot.render.slotKey}
                path={slot.render.path}
                uri={slot.render.uri}
                label={slot.render.label}
                mimeType={slot.render.mimeType}
                widthPx={slot.render.widthPx}
                heightPx={slot.render.heightPx}
                framed={slot.render.framed}
              />
            </View>
          ) : null}
        </Pressable>
      );
    }
    const match = hitRows.has(item.rowFromBottom);
    const basePress = expanderFor(item) ?? tap;
    const onLinePress = slot
      ? () => {
          if (slot.open.fullRowTap) { openInlineTarget(slot.open); return; }
          const pressed = pressedLine.current && pressedLine.current.line === item ? pressedLine.current.x : -1;
          if (pressed >= slot.open.leftPx && pressed <= slot.open.leftPx + slot.open.widthPx) {
            openInlineTarget(slot.open);
            return;
          }
          basePress();
        }
      : basePress;
    const lineNode = (
      <TerminalLine
        line={item}
        style={lineStyle}
        tint={tint}
        size={size}
        onPress={onLinePress}
        onPressIn={nativeSelect ? pressIn : undefined}
        onPressOut={nativeSelect ? pressOut : undefined}
        cursor={cursor && item.rowFromBottom === cursor.rowFromBottom && item.segmentFromBottom === 0 ? cursor.column : undefined}
        findNeedle={match ? needle : undefined}
        findCurrent={match && item.rowFromBottom === currentMatchFromBottom}
      />
    );
    if (!slot) return lineNode;
    return (
      <View
        testID={slot.render ? `terminal-inline-grid-row-${slot.render.label}` : undefined}
        style={[styles.inlineSlotRow, { height: lineHeight }, slot.render ? styles.inlineSlotAnchor : null]}
      >
        {lineNode}
        {slot.render ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: slot.render.topPx,
              left: slot.render.leftPx,
              width: slot.render.widthPx,
              height: slot.render.heightPx,
            }}
          >
            <TerminalInlineImage
              slotKey={slot.render.slotKey}
              path={slot.render.path}
              uri={slot.render.uri}
              label={slot.render.label}
              mimeType={slot.render.mimeType}
              widthPx={slot.render.widthPx}
              heightPx={slot.render.heightPx}
              framed={slot.render.framed}
            />
          </View>
        ) : null}
      </View>
    );
  };
  const hasRenderedInlineImages = inlineSlots.size > 0;
  const terminalList = (
    <GestureDetector gesture={nativeScroll}>
    <FlatList
      ref={list}
      testID="terminal-output-list"
      style={styles.fill}
      inverted
      data={lines}
      keyExtractor={positionedLineKey}
      renderItem={renderLine}
      extraData={`${cursor ? `${cursor.rowFromBottom}:${cursor.column}` : ''}|${inlineSlotsRevision}`}
      getItemLayout={(_, index) => ({ length: lineHeight, offset: lineHeight * index, index })}
      initialNumToRender={60}
      maxToRenderPerBatch={60}
      windowSize={9}
      onScroll={onScroll}
      onEndReached={reachedHistoryEdge}
      onEndReachedThreshold={6}
      onScrollBeginDrag={beginDrag}
      onContentSizeChange={(_, height) => { scrollRange.current = Math.max(0, height - viewportHeight); restoreOffset(); ensureHistoryRunway(); }}
      onLayout={restoreOffset}
      onScrollEndDrag={(event) => { noteOffset(event); settle(); }}
      onMomentumScrollBegin={() => { dragging.current = true; }}
      onMomentumScrollEnd={(event) => { noteOffset(event); settle(); }}
      nestedScrollEnabled
      // Every frame at 60 Hz: a long press right after a fling finds its line from the last offset.
      scrollEventThrottle={16}
      alwaysBounceVertical
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      removeClippedSubviews={Platform.OS === 'android' && !hasRenderedInlineImages}
      contentContainerStyle={styles.content}
      ListFooterComponent={browse ? <HistoryEdge state={state} session={session} /> : undefined}
    />
    </GestureDetector>
  );

  // The selection layer sits beside the viewport, not inside it: holding a
  // handle or a menu button must not start another long press.
  const viewport = (
    <View style={[styles.fill, styles.clip]}>
    <GestureDetector gesture={viewportGesture}>
      <View testID="terminal-viewport" style={styles.fill} onLayout={onViewportLayout}>
        {terminalWrap ? terminalList : (
          <ScrollView ref={horizontal} testID="terminal-horizontal-scroll" horizontal directionalLockEnabled nestedScrollEnabled alwaysBounceVertical={false} style={styles.fill}
            contentContainerStyle={{ width: contentWidth, height: viewportHeight }}
            onScroll={(event) => { horizontalOffset.current = event.nativeEvent.contentOffset.x; if (selectionRef.current) selectionLayer.current?.sync(scrollOffset.current, horizontalOffset.current); scheduleScrollEnd(); }} onScrollEndDrag={savePosition} scrollEventThrottle={32}>
            <View testID="terminal-raw-frame" style={{ width: contentWidth, height: viewportHeight }}>{terminalList}</View>
          </ScrollView>
        )}
      </View>
    </GestureDetector>
        {nativeSelect ? <TerminalSelectionLayer ref={selectionLayer} geometry={geometry} lineWidth={lineWidth} lineHeight={lineHeight}
          inset={SIDE_PADDING} bottomInset={LIST_BOTTOM_PADDING} viewportHeight={viewportHeight}
          onDrag={dragHandle} onDragEnd={dragEnded} onCopy={copySelection} onPreviewImage={selectedImagePath ? previewSelectedImage : undefined} onSelectAll={selectAll} onCancel={endSelection} /> : null}
        {copyNotice ? <View style={styles.copyNotice} pointerEvents="none"><Text testID="terminal-copy-notice" style={styles.copyNoticeText}>{copyNotice}</Text></View> : null}
    </View>
  );

  return (
    <View testID="terminal-output" style={[styles.container, { backgroundColor: tint.bg }]} onLayout={onLayout}>
      {!floating ? <View style={styles.toolRow}>
        <Pressable style={styles.tools} onPress={() => setTerminalWrap(!terminalWrap)} accessibilityRole="button" accessibilityLabel={terminalWrap ? '切换为原始列宽' : '切换为自动折行'}><Text style={styles.toolsText}>{terminalWrap ? '自动折行' : '原始列宽 ↔'}</Text></Pressable>
        {inlineFind ? <View style={styles.toolGroup}>
          <Pressable style={styles.tools} onPress={openFind} accessibilityRole="button" accessibilityLabel="在终端输出中搜索"><Text style={styles.toolsText}>搜索</Text></Pressable>
          <Pressable style={styles.tools} onPress={openOutput} accessibilityRole="button" accessibilityLabel="复制终端输出"><Text style={styles.toolsText}>复制输出</Text></Pressable>
        </View> : <Pressable style={styles.tools} onPress={openTools} accessibilityRole="button" accessibilityLabel="搜索和复制终端输出">
          <Text style={styles.toolsText}>搜索 · 复制输出</Text>
        </Pressable>}
      </View> : null}
      {!floating ? status : null}
      {inlineFind ? <View style={styles.fill}>
        {viewport}
        {findOpen ? <TerminalFindBar query={findQuery} onChangeQuery={(query) => { setFindQuery(query); setFindStep(0); }} total={hits.length} current={findCurrent}
          onStep={(step) => setFindStep((current) => current + step)} onClose={closeFind} focusRequest={findFocus} /> : null}
      </View> : viewport}
      {lines.length === 0 && placeholder ? (
        <View testID="terminal-placeholder" style={styles.placeholder} pointerEvents="box-none">
          <Text style={styles.placeholderText}>{placeholder}</Text>
          {placeholderAction ? <Pressable testID="terminal-placeholder-action" onPress={placeholderAction.onPress} style={({ pressed }) => [styles.placeholderButton, pressed && styles.placeholderButtonPressed]}
            accessibilityRole="button" accessibilityLabel={placeholderAction.label}>
            <Text style={styles.placeholderButtonText}>{placeholderAction.label}</Text>
          </Pressable> : null}
        </View>
      ) : null}
      {floating ? <View testID="terminal-floating-status" style={styles.floating} pointerEvents="box-none">{status}</View> : null}
      {floating && programButtons ? (
        <View testID="terminal-application-scroll" style={styles.programRail} pointerEvents="box-none">
          <Pressable testID="terminal-application-older" style={({ pressed }) => [styles.programButton, pressed && styles.programButtonPressed]} hitSlop={4} onPress={() => moveApplication(3)}
            accessibilityRole="button" accessibilityLabel="向上滚动程序" accessibilityHint="也可以在终端上下滑动"><Text style={styles.programButtonText}>↑</Text></Pressable>
          <Pressable testID="terminal-application-newer" style={({ pressed }) => [styles.programButton, pressed && styles.programButtonPressed]} hitSlop={4} onPress={() => moveApplication(-3)}
            accessibilityRole="button" accessibilityLabel="向下滚动程序" accessibilityHint="也可以在终端上下滑动"><Text style={styles.programButtonText}>↓</Text></Pressable>
        </View>
      ) : null}
      {imageCtx && !selection && !toolsOpen && !findOpen && hasInlineGraphics ? (
        <View testID="terminal-image-chips" style={styles.imageChips} pointerEvents="box-none">
          <Pressable
            onPress={() => imageCtx.openSnapshot('终端内联图片')}
            style={({ pressed }) => [styles.imageChip, pressed && styles.programButtonPressed]}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="查看终端内联图片画面"
          >
            <Text style={styles.imageChipBadge}>画面</Text>
            <Text style={styles.imageChipText}>查看终端图片</Text>
          </Pressable>
        </View>
      ) : null}
      {pinchSize !== null ? (
        <View style={styles.sizeBadge} pointerEvents="none">
          <Text style={styles.sizeBadgeText}>
            {pinchSize} pt · {columns} 列
          </Text>
        </View>
      ) : null}
      {browse && !selection ? (
        <Pressable style={styles.jump} hitSlop={JUMP_SLOP} onPress={jumpToLive} accessibilityRole="button" accessibilityLabel="回到最新输出">
          <Text style={styles.jumpText}>{browse.liveChanged ? '有新输出' : '回到底部'} ↓</Text>
        </Pressable>
      ) : null}
      {toolsOpen ? <TerminalTools visible onClose={() => { setToolsOpen(false); if (wasLiveBeforeTools.current) session.resumeLive(); }} state={state} session={session} /> : null}
    </View>
  );
}

type LineProps = {
  line: PositionedLine; style: TextStyle; size: number; onPress: () => void; cursor?: number;
  /** The terminal's colours now (appearance settings): spans take their styles from them. */
  tint: TerminalColors;
  /** Phones: where a finger is down on the line, for a long press to start from. */
  onPressIn?: (line: PositionedLine, x: number) => void; onPressOut?: () => void;
  /** Find bar: the normalized query, on lines of matching rows only; `findCurrent` on the selected match. */
  findNeedle?: string; findCurrent?: boolean;
};

const TerminalLine = memo(function TerminalLine({ line, style, tint, size, onPress, onPressIn, onPressOut, cursor, findNeedle: needle, findCurrent = false }: LineProps) {
  const web = Platform.OS === 'web';
  // react-native-web gives a Text with `onPress` a pointing hand; a click handler keeps the text cursor.
  // No grey press highlight on iOS: a long press selects instead.
  const press = (web ? { onClick: onPress } : {
    onPress, onPressOut, suppressHighlighting: true,
    onPressIn: onPressIn ? (event: { nativeEvent: { locationX: number } }) => onPressIn(line, event.nativeEvent.locationX) : undefined,
  }) as object;
  const text = { style, ...press, selectable: web, allowFontScaling: false, ...terminalLineData(line) };
  if (cursor !== undefined) {
    const { before, at, after } = splitAtCursor(line.spans, cursor);
    return (
      <Text {...text} numberOfLines={1} ellipsizeMode="clip">
        {before.map((span, index) => <SpanText key={`b${index}`} span={span} size={size} tint={tint} />)}
        {/* Web: marked so the input method can compose at the cursor (terminalCursorAnchor). */}
        {web ? <Text {...TERMINAL_CURSOR_DATA}><SpanText span={at} size={size} tint={tint} mark={cursorStyle(tint)} /></Text> : <SpanText span={at} size={size} tint={tint} mark={cursorStyle(tint)} />}
        {after.map((span, index) => <SpanText key={`a${index}`} span={span} size={size} tint={tint} />)}
      </Text>
    );
  }
  if (line.spans.length === 0) return <Text {...text}> </Text>;
  const marked = needle ? markSpans(line.spans, needle) : null;
  if (marked?.some((span) => span.hit)) {
    const hit = findCurrent ? CURRENT_MATCH_STYLE : MATCH_STYLE;
    return (
      <Text {...text} numberOfLines={1} ellipsizeMode="clip">
        {marked.map((span, index) => <SpanText key={index} span={span} size={size} tint={tint} mark={span.hit ? hit : undefined} />)}
      </Text>
    );
  }
  if (line.spans.length === 1 && line.spans[0].attr === DEFAULT_ATTR && !web) {
    return <Text {...text} numberOfLines={1} ellipsizeMode="clip">{line.spans[0].text}</Text>;
  }
  return (
    <Text {...text} numberOfLines={1} ellipsizeMode="clip">
      {line.spans.map((span, index) => <SpanText key={index} span={span} size={size} tint={tint} />)}
    </Text>
  );
});

/** A block (the theme's own cursor colours, or the chosen text colour), the character under it in the background colour. */
const cursorStyles = new WeakMap<TerminalColors, TextStyle>();
function cursorStyle(tint: TerminalColors): TextStyle {
  let style = cursorStyles.get(tint);
  if (!style) { style = { backgroundColor: tint.cursor.bg, color: tint.cursor.fg }; cursorStyles.set(tint, style); }
  return style;
}
const MATCH_STYLE: TextStyle = { backgroundColor: 'rgba(224, 175, 104, 0.35)' };
const CURRENT_MATCH_STYLE: TextStyle = { backgroundColor: colors.yellow, color: colors.terminal };
/**
 * react-native-web draws `numberOfLines={1}` with `white-space: nowrap`, which
 * collapses runs of spaces (indentation, columns, boxes, the cursor's cell)
 * and ends a cut line with "…". Runs inside inherit `pre`.
 */
const WEB_LINE = { whiteSpace: 'pre', textOverflow: 'clip' } as unknown as TextStyle;

/** One styled run; on the web every non-GeistMono glyph gets a box of its terminal width. */
function SpanText({ span, size, tint, mark }: { span: Span; size: number; tint: TerminalColors; mark?: TextStyle }) {
  const attr = span.attr === DEFAULT_ATTR ? null : styleForAttr(span.attr, tint);
  const style = mark ? [attr, mark] : attr;
  if (Platform.OS !== 'web') return <Text style={style}>{span.text}</Text>;
  const runs = cellRuns(span.text);
  if (runs.length === 1 && runs[0].kind === 'text') return <Text style={style}>{span.text}</Text>;
  const cell = size * MONO_ADVANCE_EM;
  return (
    <Text style={style}>
      {runs.map((run, index) => run.kind === 'text' ? run.text : (
        <Text key={index} style={(run.kind === 'wide'
          // CJK glyphs advance 1 em; spacing makes each exactly two cells.
          ? { display: 'inline-block', width: run.cells * cell, letterSpacing: 2 * cell - size }
          : { display: 'inline-block', width: run.cells * cell, textAlign: 'center' }) as unknown as TextStyle}>{run.text}</Text>
      ))}
    </Text>
  );
}

/**
 * The computer's cursor on the live screen: the line it is on and its cell.
 * Hidden while reading history, past the last row (the relay's "hidden"), on
 * a row that wraps into several lines, and for the (0, 0) placeholder older
 * relays send.
 */
export function liveCursor(state: TerminalState, rows: readonly string[], singleLine: (row: string) => boolean): { rowFromBottom: number; column: number } | null {
  const { x, y } = state.screen.cursor;
  if (state.browse || state.subscription !== 'live' || !Number.isInteger(x) || !Number.isInteger(y) || y < 0 || y >= rows.length || x < 0) return null;
  if (x === 0 && y === 0 && rows.length > 1) return null;
  if (!singleLine(rows[y])) return null;
  return { rowFromBottom: rows.length - 1 - y, column: x };
}

/** Splits a line at terminal cell `column`, padding with spaces when the cursor sits past the text. */
export function splitAtCursor(spans: readonly Span[], column: number): { before: Span[]; at: Span; after: Span[] } {
  const before: Span[] = [], after: Span[] = [];
  let at: Span | null = null;
  let used = 0;
  for (const span of spans) {
    if (at) { after.push(span); continue; }
    const chars = Array.from(span.text);
    let index = 0, prefix = '';
    for (; index < chars.length; index++) {
      const width = codePointWidth(chars[index].codePointAt(0)!);
      if (width > 0 && used + width > column) break;
      prefix += chars[index]; used += width;
    }
    if (index === chars.length) { before.push(span); continue; }
    if (prefix) before.push({ text: prefix, attr: span.attr });
    let next = index + 1, covered = chars[index];
    while (next < chars.length && codePointWidth(chars[next].codePointAt(0)!) === 0) covered += chars[next++];
    at = { text: covered, attr: span.attr };
    const rest = chars.slice(next).join('');
    if (rest) after.push({ text: rest, attr: span.attr });
  }
  if (!at) {
    if (column > used) before.push({ text: ' '.repeat(column - used), attr: DEFAULT_ATTR });
    at = { text: ' ', attr: DEFAULT_ATTR };
  }
  return { before, at, after };
}

/** Gestures on the web: a pause in scroll events this long ends one. */
const WEB_SCROLL_END_MS = 150;
/** A line pressed this recently is where a long press starts (it takes 450 ms). */
const PRESSED_LINE_MS = 1500;
/** A tap on a line this soon after a long press ends belongs to that long press. */
const LONG_PRESS_TAP_GUARD_MS = 400;
/** While a selection handle is held at the top or bottom edge, the list moves up to a line this often. */
const AUTO_SCROLL_MS = 32;
/** A full repaint is checked once its frames settle, and at most this often. */
const REPAINT_SETTLE_MS = 250;
const REPAINT_INTERVAL_MS = 750;
/** The find bar covers the top of the terminal: a match under it is scrolled clear. */
const FIND_BAR_CLEARANCE = 44;

/** Shown above the oldest loaded line while browsing history. */
function HistoryEdge({ state, session }: { state: TerminalState; session: TerminalSession }) {
  const browse = state.browse;
  if (!browse) return null;
  let content;
  if (browse.loading) {
    content = <Text style={styles.edgeText}>正在加载更早的输出…</Text>;
  } else if (browse.error) {
    content = (
      <Pressable style={styles.edgeButton} onPress={() => void session.loadOlder({ retry: true })} accessibilityRole="button">
        <Text style={[styles.edgeText, styles.edgeError]}>{browse.error}（{browse.restartRequired ? '点按重新加载' : '点按重试'}）</Text>
      </Pressable>
    );
  } else if (browse.exhausted) {
    content = recordAfterScrollback(state)
      ? <Pressable testID="terminal-history-edge-record" style={styles.edgeButton} onPress={() => void session.browseRecord()} accessibilityRole="button">
        <Text style={styles.edgeText}>— 终端只保留到这里 · 点按查看完整会话记录 —</Text>
      </Pressable>
      : <Text style={styles.edgeText}>— 已到本次可读取的最早输出 —</Text>;
  } else {
    content = <Pressable style={styles.edgeButton} onPress={() => void session.loadOlder()} accessibilityRole="button"><Text style={styles.edgeText}>继续上滑或点按加载更早的输出</Text></Pressable>;
  }
  return <View style={styles.edge}>{content}</View>;
}

/** An ordinary browse at the start of the terminal's scrollback, with a session record to read instead. */
function recordAfterScrollback(state: TerminalState): boolean {
  const browse = state.browse;
  return Boolean(browse && browse.kind !== 'application' && browse.exhausted && !browse.loading && state.sessionRecord === true && !state.applicationScroll);
}

// Small history buttons keep their look; the slop brings each touch area to about 44 pt.
const LOAD_SLOP = { top: 9, bottom: 9, left: 6, right: 6 };
const JUMP_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };

const styles = StyleSheet.create({
  toolRow: { flexDirection: 'row', justifyContent: 'space-between' },
  toolGroup: { flexDirection: 'row' },
  readingNotice: { color: colors.muted, fontSize: 12, paddingHorizontal: 12, paddingBottom: 5 },
  historyRetry: { paddingHorizontal: 12, paddingVertical: 6 },
  historyStatus: { paddingHorizontal: 12, paddingBottom: 5, flexDirection: 'row', alignItems: 'center', gap: 8 },
  stableHistoryStatus: { height: 37 },
  historyStatusText: { flex: 1, color: colors.muted, fontSize: 12, lineHeight: 17 },
  // Bottom left, beside "回到底部": the top of the list holds the history edge's own message.
  floating: { position: 'absolute', bottom: 8, left: 8, right: 128, alignItems: 'flex-start', gap: 4 },
  floatingStatus: {
    maxWidth: '100%',
    paddingLeft: 10,
    paddingRight: 4,
    paddingTop: 4,
    paddingBottom: 4,
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  floatingStatusText: { flexShrink: 1, color: colors.muted, fontSize: 12, lineHeight: 17 },
  copyNotice: { position: 'absolute', bottom: 12, alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16, backgroundColor: colors.surfaceRaised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  copyNoticeText: { color: colors.ink, fontSize: 13 },
  floatingNotice: { maxWidth: '100%', paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6, borderRadius: 8, backgroundColor: colors.surface, overflow: 'hidden' },
  historyLoad: { paddingHorizontal: 9, paddingVertical: 6, borderRadius: 6, backgroundColor: colors.surfaceRaised },
  historyLoadText: { color: colors.blue, fontSize: 12 },
  tools: { alignSelf: 'flex-end', paddingHorizontal: 12, paddingVertical: 5 },
  toolsText: { color: colors.muted, fontSize: 12 },
  container: { flex: 1, backgroundColor: colors.canvas },
  fill: { flex: 1, minHeight: 0 },
  // The selection layer draws handles and highlight past the lines on screen.
  clip: { overflow: 'hidden' },
  content: { paddingHorizontal: SIDE_PADDING, paddingTop: LIST_BOTTOM_PADDING },
  inlineSlotRow: { overflow: 'visible' },
  inlineSlotAnchor: { zIndex: 2 },
  edge: { minHeight: 48, paddingVertical: 2, alignItems: 'center', justifyContent: 'center' },
  edgeButton: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  edgeText: { color: colors.muted, fontSize: 12 },
  edgeError: { color: colors.red },
  placeholder: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 32 },
  placeholderText: { color: colors.muted, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  placeholderButton: { minWidth: 96, minHeight: 44, paddingHorizontal: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceRaised },
  placeholderButtonPressed: { backgroundColor: colors.divider },
  placeholderButtonText: { color: colors.blue, fontSize: 15, fontWeight: '600' },
  programRail: { position: 'absolute', top: 0, bottom: 0, right: 6, justifyContent: 'center', gap: 10 },
  programButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    opacity: 0.9,
  },
  programButtonPressed: { backgroundColor: colors.divider },
  programButtonText: { color: colors.ink, fontSize: 17 },
  sizeBadge: {
    position: 'absolute',
    top: 10,
    alignSelf: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    backgroundColor: colors.surfaceRaised,
  },
  sizeBadgeText: { color: colors.ink, fontSize: 12 },
  imageChips: {
    position: 'absolute',
    top: 8,
    right: 8,
    left: 8,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
  },
  imageChip: {
    maxWidth: 190,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  imageChipBadge: { color: colors.magenta, fontSize: 10, fontWeight: '700', fontFamily: fonts.mono },
  imageChipText: { flexShrink: 1, color: colors.ink, fontSize: 12 },
  jump: {
    position: 'absolute',
    bottom: 10,
    right: 12,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  jumpText: { color: colors.ink, fontSize: 13 },
});
