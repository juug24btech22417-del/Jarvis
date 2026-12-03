// Offline text detection with Windows' own OCR engine.
//
// Grounding order is: UI Automation (exact, structured) → this → vision models.
// This exists because plenty of real windows publish no controls at all:
// browsers with renderer accessibility off, canvas apps, games, some Electron
// builds. Windows can still read those pixels locally, with no key, no quota and
// no network, which is what keeps "teach me this" working when every vision
// provider is throttled.

import { spawn } from "child_process";
import os from "os";
import path from "path";
import fs from "fs/promises";
import { IS_WINDOWS, type ScreenFrame } from "./desktop";
import type { UiElement } from "./uia";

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
