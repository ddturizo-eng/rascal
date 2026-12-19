/**
 * Paleta dominante de una captura: los píxeles se agrupan en cubos de 5 bits por canal, se suman
 * por cubo (media real de cada uno) y se eligen los más poblados que no se parezcan entre sí.
 * Los píxeles casi transparentes no cuentan.
 */
export function palette(rgba: Uint8ClampedArray | number[], max = 6, minDistance = 28): string[] {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  // Una de cada `step` muestras basta para una captura grande.
  const pixels = rgba.length / 4;
  const step = Math.max(1, Math.floor(pixels / 60000));
  for (let i = 0; i < pixels; i += step) {
    const o = i * 4;
    if (rgba[o + 3] < 128) continue;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const c = buckets.get(key);
    if (c) {
      c.n++;
      c.r += r;
      c.g += g;
      c.b += b;
    } else buckets.set(key, { n: 1, r, g, b });
  }
  const ranked = [...buckets.values()].map((c) => ({ n: c.n, rgb: [c.r / c.n, c.g / c.n, c.b / c.n] })).sort((a, b) => b.n - a.n);
  const out: number[][] = [];
  for (const c of ranked) {
    if (out.length >= max) break;
    if (out.some((o) => distance(o, c.rgb) < minDistance)) continue;
    out.push(c.rgb);
  }
  return out.map(toHex);
}

const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const toHex = (rgb: number[]) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

/** `#rrggbb` → `oklch(L% C H)` (CSS Color 4), con 1 decimal en L y 3 en C. */
export function oklch(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(A, B);
  const H = C < 0.0005 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${H.toFixed(1)})`;
}

/** Píxeles de un PNG (o cualquier imagen) reducido a 200 px de ancho como mucho. */
export async function pixelsOf(blob: Blob): Promise<Uint8ClampedArray> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 200 / bmp.width);
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d");
  if (!ctx) return new Uint8ClampedArray();
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return ctx.getImageData(0, 0, w, h).data;
}
