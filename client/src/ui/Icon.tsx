import { SymbolView } from 'expo-symbols';
import type { ComponentProps } from 'react';

type SymbolName = ComponentProps<typeof SymbolView>['name'];

/** SF Symbols on iOS, Material Symbols (bundled font, no Google Play services) on Android and the web. */
const ICONS = {
  workspaces: { ios: 'square.stack.3d.up.fill', android: 'stacks', web: 'stacks' },
  terminal: { ios: 'terminal.fill', android: 'terminal', web: 'terminal' },
  inbox: { ios: 'bell.fill', android: 'notifications', web: 'notifications' },
  settings: { ios: 'gearshape.fill', android: 'settings', web: 'settings' },
  back: { ios: 'chevron.left', android: 'arrow_back_ios_new', web: 'arrow_back_ios_new' },
  forward: { ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' },
  computer: { ios: 'desktopcomputer', android: 'desktop_mac', web: 'desktop_mac' },
  search: { ios: 'magnifyingglass', android: 'search', web: 'search' },
  plus: { ios: 'plus', android: 'add', web: 'add' },
  batteryFull: { ios: 'battery.100', android: 'battery_android_full', web: 'battery_android_full' },
  batteryHigh: { ios: 'battery.75', android: 'battery_android_5', web: 'battery_android_5' },
  batteryHalf: { ios: 'battery.50', android: 'battery_android_3', web: 'battery_android_3' },
  batteryLow: { ios: 'battery.25', android: 'battery_android_1', web: 'battery_android_1' },
  batteryCharging: { ios: 'battery.100.bolt', android: 'battery_android_bolt', web: 'battery_android_bolt' },
  add: { ios: 'plus', android: 'add', web: 'add' },
  check: { ios: 'checkmark', android: 'check', web: 'check' },
  close: { ios: 'xmark', android: 'close', web: 'close' },
  expand: { ios: 'chevron.down', android: 'expand_more', web: 'expand_more' },
  demo: { ios: 'play.rectangle', android: 'slideshow', web: 'slideshow' },
  wrap: { ios: 'text.alignleft', android: 'wrap_text', web: 'wrap_text' },
  folder: { ios: 'folder', android: 'folder', web: 'folder' },
  copy: { ios: 'doc.on.doc', android: 'content_copy', web: 'content_copy' },
  sync: { ios: 'arrow.triangle.2.circlepath', android: 'sync', web: 'sync' },
  arrowUp: { ios: 'arrow.up', android: 'arrow_upward', web: 'arrow_upward' },
  arrowDown: { ios: 'arrow.down', android: 'arrow_downward', web: 'arrow_downward' },
  stop: { ios: 'stop.fill', android: 'stop', web: 'stop' },
  tabs: { ios: 'square.on.square', android: 'tab', web: 'tab' },
  more: { ios: 'ellipsis', android: 'more_horiz', web: 'more_horiz' },
  sparkles: { ios: 'sparkles', android: 'auto_awesome', web: 'auto_awesome' },
  keyboard: { ios: 'keyboard', android: 'keyboard', web: 'keyboard' },
  expandFull: { ios: 'arrow.up.left.and.arrow.down.right', android: 'open_in_full', web: 'open_in_full' },
  snippets: { ios: 'text.badge.plus', android: 'playlist_add', web: 'playlist_add' },
  person: { ios: 'person.crop.circle.fill', android: 'account_circle', web: 'account_circle' },
  palette: { ios: 'paintbrush.fill', android: 'palette', web: 'palette' },
  wifi: { ios: 'wifi', android: 'wifi', web: 'wifi' },
  bell: { ios: 'bell.badge.fill', android: 'notifications_active', web: 'notifications_active' },
  shield: { ios: 'checkmark.shield.fill', android: 'verified_user', web: 'verified_user' },
  info: { ios: 'info.circle.fill', android: 'info', web: 'info' },
  qrcode: { ios: 'qrcode.viewfinder', android: 'qr_code_scanner', web: 'qr_code_scanner' },
  key: { ios: 'key.fill', android: 'vpn_key', web: 'vpn_key' },
  pin: { ios: 'pin.fill', android: 'push_pin', web: 'push_pin' },
  trash: { ios: 'trash', android: 'delete', web: 'delete' },
  clock: { ios: 'clock', android: 'schedule', web: 'schedule' },
  chatBubble: { ios: 'bubble.left.and.bubble.right.fill', android: 'forum', web: 'forum' },
  bolt: { ios: 'bolt.fill', android: 'bolt', web: 'bolt' },
  wrench: { ios: 'wrench.and.screwdriver.fill', android: 'build', web: 'build' },
} as const satisfies Record<string, SymbolName>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color: string }) {
  return <SymbolView name={ICONS[name]} size={size} tintColor={color} weight="semibold" />;
}
