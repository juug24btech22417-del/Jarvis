// Offline text detection with Windows' own OCR engine.
//
// Grounding order is: UI Automation (exact, structured) → this → vision models.
// This exists because plenty of real windows publish no controls at all:
// browsers with renderer accessibility off, canvas apps, games, some Electron
// builds. Windows can still read those pixels locally, with no key, no quota and
// no network, which is what keeps "teach me this" working when every vision
// provider is throttled.

import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import os from "os";
import path from "path";
import fs from "fs/promises";
import readline from "readline";
import { IS_WINDOWS, type ScreenFrame } from "./desktop";
import type { UiElement } from "./uia";

class WarmOcrHelper {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private seq = 0;

  private ensure(): Promise<void> {
    if (this.child && !this.child.killed && this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const script = path.join(process.cwd(), "scripts", "ocr-helper.ps1");
      const child = spawn("powershell", ["-Mta", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], { windowsHide: true });
      child.unref();
      (child.stdout as any)?.unref?.();
      (child.stderr as any)?.unref?.();
      (child.stdin as any)?.unref?.();
      this.child = child;
      let settled = false;
      const t = setTimeout(() => { if (!settled) { settled = true; this.kill(); reject(new Error("ocr-helper boot timeout")); } }, 15_000);
      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        try {
          const msg = JSON.parse(line.trim());
          if (!settled && msg?.ready) { settled = true; clearTimeout(t); resolve(); return; }
          if (msg?.id && this.pending.has(String(msg.id))) {
            const p = this.pending.get(String(msg.id))!;
            this.pending.delete(String(msg.id));
            clearTimeout(p.timer);
            p.resolve(msg);
          }
        } catch {}
      });
      child.on("close", () => { this.child = null; this.ready = null; });
    });
    return this.ready;
  }

  public kill() {
    try { this.child?.stdin.write('{"id":"q","op":"quit"}\n'); } catch {}
    try { this.child?.kill(); } catch {}
    this.child = null; this.ready = null;
  }

  public async recognize(pngPath: string, timeoutMs = 12_000): Promise<any> {
    await this.ensure();
    const id = `o_${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("ocr timeout")); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(JSON.stringify({ id, op: "ocr", path: pngPath }) + "\n");
    });
  }
}

const gOcr = globalThis as unknown as { __jarvisWarmOcr?: WarmOcrHelper };
function getWarmOcr(): WarmOcrHelper {
  if (!gOcr.__jarvisWarmOcr) {
    gOcr.__jarvisWarmOcr = new WarmOcrHelper();
    process.once("exit", () => gOcr.__jarvisWarmOcr?.kill());
  }
  return gOcr.__jarvisWarmOcr;
}
export function killWarmOcr(): void { gOcr.__jarvisWarmOcr?.kill(); }

/**
 * Recognise the visible text of a captured frame.
 *
 * Returns lines (not single words) so a label like "Sign In" stays one
 * rectangle that a ring can point at. Coordinates are screen pixels, matching
 * what inspect/click use.
 */
export async function ocrElements(frame: ScreenFrame, timeoutMs = 20_000): Promise<UiElement[]> {
  if (!IS_WINDOWS || !frame?.png) return [];

  const file = path.join(
    os.tmpdir(),
    `jarvis_ocr_${Date.now()}_${Math.random().toString(36).slice(2)}.png`
  );
  try {
    await fs.writeFile(file, Buffer.from(frame.png, "base64"));

    // Fast path: warm persistent MTA OCR helper
    try {
      const res = await getWarmOcr().recognize(file, timeoutMs);
      if (res?.ok && Array.isArray(res.elements)) {
        return res.elements
          .map((e: any) => ({
            name: String(e.name ?? "").slice(0, 80),
            type: "Text",
            x: Number(e.x ?? 0),
            y: Number(e.y ?? 0),
            w: Number(e.w ?? 0),
            h: Number(e.h ?? 0),
          }))
          .filter(
            (e: UiElement) =>
              e.name &&
              e.w >= 4 &&
              e.h >= 6 &&
              !(e.w > frame.width * 0.92 && e.h > frame.height * 0.5)
          );
      }
    } catch {
      // fall through to one-shot ocr.ps1 fallback
    }

    const script = path.join(process.cwd(), "scripts", "ocr.ps1");
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        "powershell",
        ["-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Png", file],
        { windowsHide: true }
      );
      let stdout = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("ocr timed out"));
      }, timeoutMs);
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.on("close", () => {
        clearTimeout(timer);
        resolve(stdout);
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });

    const elements: UiElement[] = [];
    for (const line of out.split(/\r?\n/)) {
      const parts = line.split("|");
      if (parts.length < 5) continue;
      const [x, y, w, h] = parts.slice(0, 4).map((v) => Number(v));
      const name = parts.slice(4).join("|").trim();
      if (!name || ![x, y, w, h].every((v) => Number.isFinite(v))) continue;
      if (w < 4 || h < 6) continue;
      // A full-width strip is a layout container (a header/footer), not a
      // control; a ring around it would say nothing.
      if (w > frame.width * 0.92 && h > frame.height * 0.5) continue;
      elements.push({ name: name.slice(0, 80), type: "Text", x, y, w, h });
    }
    return elements;
  } catch {
    return [];
  } finally {
    fs.unlink(file).catch(() => {});
  }
}
