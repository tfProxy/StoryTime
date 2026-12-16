// Browser code: turns a picture into a codex icon or library portrait.

/** An icon is kept square, at most this many pixels a side (it is shown round and small). */
const ICON_SIDE = 512;

/**
 * A square of the picture, scaled to at most ICON_SIDE, as a JPEG: the middle square, or with `top`, a square near the
 * top of a tall picture (where a character card's face usually is).
 */
export async function squareIcon(blob: Blob, opts: { top?: boolean } = {}): Promise<Blob> {
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw new Error("That file isn't an image this browser can read.");
  });
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.max(1, Math.min(ICON_SIDE, side));
  const canvas = document.createElement("canvas");
  canvas.width = out;
  canvas.height = out;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't prepare the picture.");
  ctx.fillStyle = "#fff"; // a see-through picture gets a white page behind it
  ctx.fillRect(0, 0, out, out);
  const y = (bitmap.height - side) * (opts.top ? 0.15 : 0.5);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, y, side, side, 0, 0, out, out);
  bitmap.close();
  const made = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  if (!made) throw new Error("Couldn't prepare the picture.");
  return made;
}
