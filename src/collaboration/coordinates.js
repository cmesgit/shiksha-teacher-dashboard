/**
 * Screen coordinates for Shiksha Remote (RC-015).
 *
 * The companion is sent normalised `u`/`v` in [0,1] against the SHARED DESKTOP,
 * never pixels. The video element the controller is looking at is almost never
 * the same size or aspect ratio as that desktop, so every pointer event has to
 * be inverted through the letterbox transform before it means anything.
 *
 * Note: Getting this wrong is silent. A wrong scale still produces a plausible
 * number in [0,1], the packet is accepted, and the remote cursor simply lands
 * somewhere else — there is no error anywhere in the system. That is why the
 * transform is isolated here with its own tests rather than inlined at the
 * event handler.
 */

/**
 * Where the video's picture actually sits inside its element.
 *
 * A video with `object-fit: contain` is centred and letterboxed: the picture
 * keeps the source aspect ratio and the leftover space is dead area. Clicks in
 * that dead area are NOT on the remote desktop and must be rejected, not
 * clamped — clamping would silently move the click to the nearest edge, which
 * is a plausible-looking wrong answer.
 */
export function contentBox(elementWidth, elementHeight, sourceWidth, sourceHeight) {
  if (!(elementWidth > 0 && elementHeight > 0 && sourceWidth > 0 && sourceHeight > 0)) {
    return null;
  }
  const elementRatio = elementWidth / elementHeight;
  const sourceRatio = sourceWidth / sourceHeight;
  if (sourceRatio > elementRatio) {
    // Source is wider: full width, bars top and bottom.
    const height = elementWidth / sourceRatio;
    return { x: 0, y: (elementHeight - height) / 2, width: elementWidth, height };
  }
  // Source is taller or equal: full height, bars left and right.
  const width = elementHeight * sourceRatio;
  return { x: (elementWidth - width) / 2, y: 0, width, height: elementHeight };
}

/**
 * A pointer event's position, as normalised desktop coordinates.
 *
 * `offsetX`/`offsetY` are relative to the element's padding box. Returns null
 * when the point is outside the picture, or when any input is not a finite
 * number — a NaN here would otherwise be serialised into a packet and refused
 * by the companion as malformed, which is a confusing way to learn that a
 * layout measured zero.
 */
export function toNormalised(offsetX, offsetY, box) {
  if (!box) return null;
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) return null;
  if (!(box.width > 0 && box.height > 0)) return null;

  const u = (offsetX - box.x) / box.width;
  const v = (offsetY - box.y) / box.height;
  // Strictly inside. The dead letterbox area is not the desktop.
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { u, v };
}

/**
 * Round to the wire's precision.
 *
 * Four decimals is ~0.1px on a 1920-wide desktop — below what anyone can aim —
 * and it keeps packets small and comparable, which matters because motion is
 * coalesced by value: unrounded floats would make every sample look like a
 * move and defeat the coalescing.
 */
export function quantise(n) {
  return Math.round(n * 10000) / 10000;
}

/** True when two normalised points are the same at wire precision. */
export function samePoint(a, b) {
  if (!a || !b) return false;
  return quantise(a.u) === quantise(b.u) && quantise(a.v) === quantise(b.v);
}
