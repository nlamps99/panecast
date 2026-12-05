/**
 * Paths dropped from the desktop's file tree onto the terminal or its input.
 * The input bar on screen takes them as it takes an uploaded file's path:
 * at the cursor, quoted when needed, or straight to the terminal in live mode.
 */
type Listener = (path: string) => void;
const listeners = new Set<Listener>();

export function onPathDrop(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** False when no input bar is on screen to take it. */
export function dropPath(path: string): boolean {
  if (!listeners.size) return false;
  for (const listener of listeners) listener(path);
  return true;
}
