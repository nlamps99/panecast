import { latestTurnImages, sameImages } from '../conversationImages';
import type { AgentItem } from '../sourceStore';

const item = (id: string, type: string, paths: string[] = []): AgentItem => ({ id, type, ...(paths.length ? { images: paths.map((path) => ({ path, mimeType: 'image/png' })) } : {}) });

it('takes the images of the latest turn only, the newest kept', () => {
  const items = [
    item('1', 'userMessage'), item('2', 'commandExecution', ['/old.png']),
    item('3', 'userMessage', ['/pasted.png']), item('4', 'commandExecution', ['/a.png', '/b.png']), item('5', 'toolExecution', ['/b.png', '/c.png']),
    item('6', 'agentMessage'), item('7', 'commandExecution', ['/d.png']),
  ];
  expect(latestTurnImages(items).map((image) => image.path)).toEqual(['/a.png', '/b.png', '/c.png', '/d.png']);
  expect(latestTurnImages(items, 10).map((image) => image.path)).toEqual(['/pasted.png', '/a.png', '/b.png', '/c.png', '/d.png']);
});

it('has none for a turn without images, or before any turn', () => {
  expect(latestTurnImages([item('1', 'userMessage', ['/x.png']), item('2', 'userMessage')])).toEqual([]);
  expect(latestTurnImages([item('1', 'commandExecution', ['/x.png'])]).map((image) => image.path)).toEqual(['/x.png']);
  expect(latestTurnImages([])).toEqual([]);
});

it('compares lists by what they show', () => {
  expect(sameImages([{ path: '/a.png' }], [{ path: '/a.png', mimeType: 'image/png' }])).toBe(true);
  expect(sameImages([{ path: '/a.png' }], [{ path: '/b.png' }])).toBe(false);
  expect(sameImages([], [{ path: '/a.png' }])).toBe(false);
});
