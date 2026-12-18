import type { AgentImage, AgentItem } from './sourceStore';

/**
 * The images of a conversation's latest turn, oldest first: what the agent
 * just looked at or made (Codex's image tool, a screenshot it took, a file it
 * viewed) and what the person pasted. A terminal shows none of them, since
 * the agent's TUI prints only text, so the terminal view offers these
 * instead. At most `max`, the newest kept.
 */
export function latestTurnImages(items: readonly AgentItem[], max = 4): AgentImage[] {
  let start = 0;
  for (let index = items.length - 1; index >= 0; index--) {
    if (items[index].type === 'userMessage') { start = index; break; }
  }
  const out: AgentImage[] = [];
  const seen = new Set<string>();
  for (const item of items.slice(start)) {
    for (const image of item.images ?? []) {
      const key = image.path ? `p:${image.path}` : image.uri ? `u:${image.uri.slice(0, 80)}:${image.uri.length}` : '';
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(image);
    }
  }
  return out.slice(-max);
}

/** Two lists show the same images. */
export function sameImages(a: readonly AgentImage[], b: readonly AgentImage[]): boolean {
  return a.length === b.length && a.every((image, index) => image.path === b[index].path && image.uri === b[index].uri);
}
