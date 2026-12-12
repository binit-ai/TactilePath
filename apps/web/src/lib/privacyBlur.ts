// Redact detected face/plate regions client-side before WebP encoding or local persistence.
export async function blurPrivacyAreas(
  bitmap: ImageBitmap,
  boxes: Array<[number, number, number, number]>
): Promise<{ previewUrl: string; regionsBlurred: number }> {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.drawImage(bitmap, 0, 0);

  const areas: Array<[number, number, number, number]> =
    boxes.length > 0 ? boxes : [[0, 0, bitmap.width, Math.round(bitmap.height * 0.18)]];

  for (const [x, y, w, h] of areas) {
    if (w <= 2 || h <= 2) continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.filter = 'blur(14px)';
    ctx.drawImage(bitmap, 0, 0);
    ctx.restore();
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('WebP encode failed'))), 'image/webp', 0.82);
  });

  return {
    previewUrl: URL.createObjectURL(blob),
    regionsBlurred: areas.length
  };
}
