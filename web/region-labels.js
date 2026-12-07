// Shared drawing/hit-test geometry. Size is in CSS pixels, not device pixels.
export function labelBounds(ctx, label, worldOf, view) {
  const w = worldOf(label.col, label.row);
  ctx.font = `${label.size}px Georgia, serif`;
  const width = ctx.measureText(label.name).width;
  return {
    x: w.x * view.scale + view.offX,
    y: w.y * view.scale + view.offY,
    width: width + 8,
    height: label.size * 1.2 + 8,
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
