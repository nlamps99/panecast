import { reloadAppAsync } from 'expo';
import { Platform } from 'react-native';

/**
 * Starts the app again, so every style sheet is built with a new theme. The
 * connection and the screen the user was on come back by themselves.
 */
export async function reloadApp(reason: string): Promise<void> {
  if (Platform.OS === 'web') { window.location.reload(); return; }
  await reloadAppAsync(reason);
}
