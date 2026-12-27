// Local screen-change gate and frame cache.
//
// Direct TypeScript adaptation of Freefall's `src/freefall/capture/gate.py`
// (MIT License, Copyright (c) 2026 Freefall contributors; upstream
// repository https://github.com/walidboulanouar/freefall, commit
// 98c9b94ebe03bff926fb18f60092273ea39835f6).
//
// The algorithm is kept the same: compare byte-identical gray frames first,
// then a 96x60 thumbnail mean difference, then the largest change in a 4x4
// cell grid, ignoring a small caret-shaped blink. A frame is kept on change or
// when the heartbeat is due, so a model never works from a stale view without
// receiving every frame. Everything runs locally; no frame is uploaded here.

import { recordFrameCaptured, recordFrameUploaded } from "./modelTelemetry";

export interface GrayFrame {
  width: number;
  height: number;
  /** Row-major 8-bit grayscale pixels, length = width * height. */
  data: Uint8Array;
}

export const THUMB_W = 96;
export const THUMB_H = 60;
export const CELL = 4;
export const LOCAL_PER_THRESHOLD = 4.0;
export const CARET_W = 4;
export const CARET_H = 48;

export function fitSize(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  if (longEdge <= maxEdge) return { width, height };
  const s = maxEdge / longEdge;
  return { width: Math.max(1, Math.round(width * s)), height: Math.max(1, Math.round(height * s)) };
}

/** Bilinear resize of a gray frame (same resampling family as Pillow bilinear). */
export function resizeGray(frame: GrayFrame, width: number, height: number): GrayFrame {
  if (frame.width === width && frame.height === height) {
    return { width, height, data: new Uint8Array(frame.data) };
  }
  const out = new Uint8Array(width * height);
  const sx = frame.width / width;
  const sy = frame.height / height;
  for (let y = 0; y < height; y++) {
    const fy = Math.max(0, Math.min(frame.height - 1, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(frame.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.max(0, Math.min(frame.width - 1, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(frame.width - 1, x0 + 1);
      const wx = fx - x0;
      const a = frame.data[y0 * frame.width + x0] * (1 - wx) + frame.data[y0 * frame.width + x1] * wx;
      const b = frame.data[y1 * frame.width + x0] * (1 - wx) + frame.data[y1 * frame.width + x1] * wx;
      out[y * width + x] = Math.round(a * (1 - wy) + b * wy);
    }
  }
  return { width, height, data: out };
}

export function thumbnail(frame: GrayFrame): GrayFrame {
  return resizeGray(frame, THUMB_W, THUMB_H);
}

export function diffScore(a: GrayFrame | null, b: GrayFrame): number {
  if (!a) return 255;
  let sum = 0;
  const n = Math.min(a.data.length, b.data.length);
  for (let i = 0; i < n; i++) sum += Math.abs(a.data[i] - b.data[i]);
  return n ? sum / n : 255;
}

/** Exact changed-pixel bounding box: [x, y, w, h] or null. */
export function movedRect(a: GrayFrame, b: GrayFrame, level: number): [number, number, number, number] | null {
  if (a.width !== b.width || a.height !== b.height) return [0, 0, b.width, b.height];
  let minX = b.width, minY = b.height, maxX = -1, maxY = -1;
  for (let y = 0; y < b.height; y++) {
    const off = y * b.width;
    for (let x = 0; x < b.width; x++) {
      if (Math.abs(b.data[off + x] - a.data[off + x]) > level) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return [minX, minY, maxX - minX + 1, maxY - minY + 1];
}

/** Downsample by CELL with box averaging so small text changes survive. */
export function cells(frame: GrayFrame): GrayFrame {
  const width = Math.max(1, Math.floor(frame.width / CELL));
  const height = Math.max(1, Math.floor(frame.height / CELL));
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, n = 0;
      for (let dy = 0; dy < CELL && y * CELL + dy < frame.height; dy++) {
        for (let dx = 0; dx < CELL && x * CELL + dx < frame.width; dx++) {
          sum += frame.data[(y * CELL + dy) * frame.width + (x * CELL + dx)];
          n++;
        }
      }
      out[y * width + x] = Math.round(sum / Math.max(1, n));
    }
  }
  return { width, height, data: out };
}

function cellsChanged(a: GrayFrame, b: GrayFrame, level: number): boolean {
  if (a.width !== b.width || a.height !== b.height) return true;
  for (let i = 0; i < a.data.length; i++) {
    if (Math.abs(a.data[i] - b.data[i]) > level) return true;
  }
  return false;
}

export interface ChangeGateResult {
  keep: boolean;
  changed: boolean;
  score: number;
  rect: [number, number, number, number] | [];
}

export class ChangeGate {
  threshold: number;
  heartbeatMs: number;
  rect: [number, number, number, number] | [] = [];
  checks = 0;
  kept = 0;
  changedCount = 0;
  skipped = 0;
  lastKeptAt: number | null = null;

  private lastThumb: GrayFrame | null = null;
  private lastGray: GrayFrame | null = null;
  private lastCells: GrayFrame | null = null;

  constructor(threshold = 1.5, heartbeatMs = 2000) {
    this.threshold = threshold;
    this.heartbeatMs = heartbeatMs;
  }

  /** Same contract as Freefall ChangeGate.check(img, t). */
  check(img: GrayFrame, t: number, opts?: { telemetry?: boolean }): ChangeGateResult {
    this.checks += 1;
    if (opts?.telemetry !== false) recordFrameCaptured();
    const sameSize = Boolean(this.lastGray && this.lastGray.width === img.width && this.lastGray.height === img.height);
    const identical = Boolean(
      sameSize &&
      this.lastGray &&
      this.lastGray.data.length === img.data.length &&
      this.lastGray.data.every((v, i) => v === img.data[i])
    );

    let score = 0;
    let changed = false;
    let rect: [number, number, number, number] | [] = [];
    let th: GrayFrame | null = null;
    let cellFrame: GrayFrame | null = null;

    if (this.threshold > 0 && identical) {
      score = 0;
      changed = false;
    } else {
      th = thumbnail(img);
      score = diffScore(this.lastThumb, th);
      changed = score >= this.threshold;
      const local = LOCAL_PER_THRESHOLD * this.threshold;
      if (changed) {
        const full: [number, number, number, number] = [0, 0, img.width, img.height];
        if (!sameSize || !this.lastGray) rect = full;
        else rect = movedRect(this.lastGray, img, local) ?? (identical ? [] : full);
      } else if (sameSize && this.lastGray) {
        if (!this.lastCells) this.lastCells = cells(this.lastGray);
        cellFrame = cells(img);
        if (cellsChanged(this.lastCells, cellFrame, local)) {
          const r = movedRect(this.lastGray, img, local);
          const caret = Boolean(r && r[2] <= CARET_W && r[3] <= CARET_H);
          changed = !caret;
          rect = r ?? [];
        }
      }
    }

    const heartbeat = this.lastKeptAt === null || t - this.lastKeptAt >= this.heartbeatMs;
    const keep = changed || heartbeat;
    if (keep) {
      if (th) {
        this.lastThumb = th;
        this.lastGray = { width: img.width, height: img.height, data: new Uint8Array(img.data) };
        this.lastCells = cellFrame ?? (this.lastGray ? cells(this.lastGray) : null);
      }
      this.lastKeptAt = t;
      this.kept += 1;
    } else {
      this.skipped += 1;
    }
    if (changed) this.changedCount += 1;
    this.rect = changed ? rect : [];
    return { keep, changed, score, rect };
  }

  reset(): void {
    this.lastThumb = null;
    this.lastGray = null;
    this.lastCells = null;
    this.lastKeptAt = null;
    this.rect = [];
  }
}

/**
 * Decode a base64 PNG screenshot into a gray frame locally. Uses pngjs when
 * installed; returns null if the image cannot be decoded (the caller then
 * falls back to native UIA observation without uploading anything).
 */
export function decodePngBase64ToGray(pngBase64: string, maxEdge = 640): GrayFrame | null {
  try {
    const PNG: any = require("pngjs").PNG;
    const png = PNG.sync.read(Buffer.from(pngBase64, "base64"));
    const size = fitSize(png.width, png.height, maxEdge);
    const src: GrayFrame = { width: png.width, height: png.height, data: new Uint8Array(png.width * png.height) };
    for (let i = 0, j = 0; i < png.width * png.height; i++, j += 4) {
      src.data[i] = Math.round(0.299 * png.data[j] + 0.587 * png.data[j + 1] + 0.114 * png.data[j + 2]);
    }
    return size.width === src.width && size.height === src.height ? src : resizeGray(src, size.width, size.height);
  } catch {
    return null;
  }
}

/** Mark a frame as uploaded only when a real vision request sends pixels. */
export function recordUploadedFrameIfAny(uploaded: boolean): void {
  if (uploaded) recordFrameUploaded();
}
