export const RESIZE_CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
export type ResizeCorner = typeof RESIZE_CORNERS[number];
export interface WindowRect { x: number; y: number; width: number; height: number }

/** Screen coordinates (including negative monitor origins); opposite corner stays fixed. */
export function cornerResizeBounds(start: WindowRect, corner: ResizeCorner, dx: number, dy: number): WindowRect {
  const west = corner.includes('w');
  const north = corner.includes('n');
  const width = Math.max(320, Math.round(start.width + (west ? -dx : dx)));
  const height = Math.max(200, Math.round(start.height + (north ? -dy : dy)));
  return {
    x: west ? start.x + start.width - width : start.x,
    y: north ? start.y + start.height - height : start.y,
    width,
    height,
  };
}
