// Artwork → ambient palette for the video panel.
//
// The colours come from the video's own thumbnail (i.ytimg.com sends
// Access-Control-Allow-Origin: *, so a tainted-canvas fallback is not needed).
// Buckets are weighted by saturation and mid-lightness so a single bright logo
// on a black sleeve does not dominate, and every colour is re-lit for a dark
// UI so text/controls keep their contrast.

export interface ArtworkPalette {
  primary: string;
  secondary: string;
  accent: string;
  /** rgba() for box-shadow glows. */
  glow: string;
  /** rgba() for the panel border. */
  border: string;
  /** Translucent surfaces for header/footer tinting. */
  tintStrong: string;
  tintSoft: string;
  fromArtwork: boolean;
}

export const DEFAULT_PALETTE: ArtworkPalette = {
  primary: "hsl(187 92% 60%)",
  secondary: "hsl(217 91% 68%)",
  accent: "hsl(187 96% 78%)",
  glow: "hsla(187 92% 60% / 0.42)",
  border: "hsla(187 92% 60% / 0.32)",
  tintStrong: "hsla(187 92% 55% / 0.20)",
  tintSoft: "hsla(217 91% 60% / 0.10)",
  fromArtwork: false,
};

interface Hsl {
  h: number;
  s: number; // 0..1
  l: number; // 0..1
}

function rgbToHsl(r: number, g: number, b: number): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return { h, s, l };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function paint(hsl: Hsl): { color: string; glow: string; border: string; strong: string; soft: string } {
  const h = Math.round(hsl.h);
  const s = Math.round(clamp(hsl.s, 0.42, 0.9) * 100);
  const l = Math.round(clamp(hsl.l, 0.5, 0.72) * 100);
  const color = `hsl(${h} ${s}% ${l}%)`;
  return {
    color,
    glow: `hsla(${h} ${s}% ${l}% / 0.40)`,
    border: `hsla(${h} ${s}% ${l}% / 0.34)`,
    strong: `hsla(${h} ${s}% ${Math.max(28, l - 18)}% / 0.26)`,
    soft: `hsla(${h} ${s}% ${Math.max(30, l - 12)}% / 0.12)`,
  };
}

/**
 * Quantise an RGBA bitmap into an ambient palette. Hue buckets of 15° are
 * weighted by how colourful and mid-toned each pixel is; the two heaviest
 * buckets far enough apart become primary/secondary.
 */
export function paletteFromPixels(pixels: Uint8ClampedArray): ArtworkPalette {
  const buckets = new Map<number, { weight: number; h: number; s: number; l: number; n: number }>();
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 180) continue;
    const { h, s, l } = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
    if (s < 0.16 || l < 0.07 || l > 0.94) continue;
    const key = Math.round(h / 15) % 24;
    const weight = s * (1 - Math.abs(l - 0.5) * 1.4);
    const prev = buckets.get(key);
    if (prev) {
      prev.weight += weight;
      prev.h += h;
      prev.s += s;
      prev.l += l;
      prev.n += 1;
    } else {
      buckets.set(key, { weight, h, s, l, n: 1 });
    }
  }

  const ranked = [...buckets.values()]
    .map((b) => ({ weight: b.weight, hsl: { h: b.h / b.n, s: b.s / b.n, l: b.l / b.n } }))
    .sort((a, b) => b.weight - a.weight);

  if (!ranked.length) {
    // Monochrome sleeve: a cool silver reads as artwork light without
    // pretending there was a vivid colour.
    return {
      ...DEFAULT_PALETTE,
      primary: "hsl(210 14% 74%)",
      secondary: "hsl(210 10% 62%)",
      accent: "hsl(205 18% 86%)",
      glow: "hsla(210 18% 74% / 0.32)",
      border: "hsla(210 18% 74% / 0.28)",
      tintStrong: "hsla(210 18% 74% / 0.18)",
      tintSoft: "hsla(210 12% 62% / 0.08)",
      fromArtwork: true,
    };
  }

  const primary = paint(ranked[0].hsl);
  let secondHsl = ranked[0].hsl;
  for (const entry of ranked.slice(1)) {
    const distance = Math.abs(((entry.hsl.h - ranked[0].hsl.h + 540) % 360) - 180);
    if (distance > 40) {
      secondHsl = entry.hsl;
      break;
    }
  }
  // A cover can be almost monochrome; a complementary hue keeps the waveform
  // readable instead of flattening into one colour.
  const farApart = Math.abs(((secondHsl.h - ranked[0].hsl.h + 540) % 360) - 180) > 40;
  if (!farApart) {
    secondHsl = { h: (ranked[0].hsl.h + 155) % 360, s: Math.max(0.45, ranked[0].hsl.s), l: 0.62 };
  }

  const secondary = paint(secondHsl);
  const accentHsl = { h: ranked[0].hsl.h, s: Math.min(1, ranked[0].hsl.s + 0.12), l: 0.76 };

  return {
    primary: primary.color,
    secondary: secondary.color,
    accent: paint(accentHsl).color,
    glow: primary.glow,
    border: primary.border,
    tintStrong: primary.strong,
    tintSoft: secondary.soft,
    fromArtwork: true,
  };
}

/** Load a thumbnail and read its colours. Resolves null on any failure. */
export async function extractPalette(url: string): Promise<ArtworkPalette | null> {
  if (typeof window === "undefined") return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      try {
        const size = 48;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        resolve(paletteFromPixels(data));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
