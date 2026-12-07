// Shared drawing/hit-test geometry. Size is in CSS pixels, not device pixels.

// Map text scales with the map: a label's saved `size` is its on-screen size
// at the reference zoom (the app's default view scale), and the drawn size is
// that size times a zoom factor clamped between readable limits. The factor
// depends only on the view, not on the label, so labels saved at different
// sizes keep their relative order at every zoom.
const REFERENCE_SCALE = 8;
const MIN_ZOOM_FACTOR = 1;
const MAX_ZOOM_FACTOR = 2.5;

export function textZoomFactor(view) {
  return Math.min(MAX_ZOOM_FACTOR, Math.max(MIN_ZOOM_FACTOR, view.scale / REFERENCE_SCALE));
}

// Road names use the same shared factor, damped: the square root grows more
// gently (at most ~1.58x against the cities' 2.5x), so a road name is always
// smaller than a city name at the same zoom, and both are 1x at the reference
// zoom.
export function roadTextZoomFactor(view) {
  return Math.sqrt(textZoomFactor(view));
}

// The on-screen font size (CSS pixels) for a label at the current zoom.
export function labelFontSize(label, view) {
  return Math.round(label.size * textZoomFactor(view));
}

export function labelBounds(ctx, label, worldOf, view) {
  const w = worldOf(label.col, label.row);
  ctx.font = `${labelFontSize(label, view)}px Georgia, serif`;
  const width = ctx.measureText(label.name).width;
  return {
    x: w.x * view.scale + view.offX,
    y: w.y * view.scale + view.offY,
    width: width + 8,
    height: labelFontSize(label, view) * 1.2 + 8,
  };
}

export function drawRegionLabels(ctx, labels, worldOf, view) {
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(244, 238, 222, 0.95)";
  ctx.fillStyle = "#2a2d33";
  for (const label of labels) {
    const { x, y } = labelBounds(ctx, label, worldOf, view);
    ctx.strokeText(label.name, x, y);
    ctx.fillText(label.name, x, y);
  }
  ctx.restore();
}