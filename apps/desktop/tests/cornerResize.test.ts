import { describe, expect, it } from 'vitest';
import { cornerResizeBounds, RESIZE_CORNERS } from '../src/cornerResize';

const start = { x: -600, y: 100, width: 760, height: 560 };
describe('HUD corner resize', () => {
  it('offers all four corners', () => {
    expect(RESIZE_CORNERS).toEqual(['nw', 'ne', 'sw', 'se']);
  });
  it.each([
    ['nw', -40, -30, -640, 70], ['ne', 40, -30, -600, 70],
    ['sw', -40, 30, -640, 100], ['se', 40, 30, -600, 100],
  ] as const)('%s grows with the opposite corner anchored', (corner, dx, dy, x, y) => {
    expect(cornerResizeBounds(start, corner, dx, dy)).toEqual({ x, y, width: 800, height: 590 });
  });
  it.each(['nw', 'ne', 'sw', 'se'] as const)('%s shrinks and stops at minimum without moving the opposite corner', (corner) => {
    const west = corner.includes('w');
    const north = corner.includes('n');
    const result = cornerResizeBounds(start, corner, west ? 2000 : -2000, north ? 2000 : -2000);
    expect(result.width).toBe(320);
    expect(result.height).toBe(200);
    expect(west ? result.x + result.width : result.x).toBe(west ? start.x + start.width : start.x);
    expect(north ? result.y + result.height : result.y).toBe(north ? start.y + start.height : start.y);
  });
});
