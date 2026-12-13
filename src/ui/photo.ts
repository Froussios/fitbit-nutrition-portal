import { MAX_NOTE_PHOTO } from "../core/note";

/** Sizes tried in turn, longest side in pixels and JPEG quality, until the photo fits MAX_NOTE_PHOTO. */
const STEPS: readonly (readonly [number, number])[] = [
  [1024, 0.72],
  [1024, 0.6],
  [800, 0.6],
  [640, 0.55],
  [480, 0.5],
];

/**
 * A photo from the camera or the gallery as a JPEG data URL small enough for a quick note: a phone photo is several
 * MB, and only needs to be clear enough to say what was eaten. Turned upright from its EXIF orientation by the browser.
 * Throws if the browser can't read it.
 */
export async function shrinkPhoto(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    for (const [side, quality] of STEPS) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("No canvas to shrink the photo with.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.startsWith("data:image/jpeg;") && url.length <= MAX_NOTE_PHOTO) return url;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("The photo is too detailed to keep, even made smaller.");
}
