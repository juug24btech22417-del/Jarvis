/**
 * Local ChangeGate tests, adapted from Freefall's capture/gate.py behavior
 * (MIT License, Copyright (c) 2026 Freefall contributors; commit
 * 98c9b94ebe03bff926fb18f60092273ea39835f6).
 */
import { ChangeGate, diffScore, fitSize, movedRect, resizeGray, thumbnail, type GrayFrame } from "../src/lib/synapse/changeGate";
import { getModelTelemetry, resetModelTelemetryForTests } from "../src/lib/synapse/modelTelemetry";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.log(`  \u2717 ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function frame(width: number, height: number, value = 240): GrayFrame {
  return { width, height, data: new Uint8Array(width * height).fill(value) };
}
function paint(f: GrayFrame, x0: number, y0: number, w: number, h: number, value: number): GrayFrame {
  const data = new Uint8Array(f.data);
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data[y * f.width + x] = value;
  return { width: f.width, height: f.height, data };
}

function main() {
  console.log("\n1. Local image helpers");
  check("fitSize keeps aspect and never upscales", JSON.stringify(fitSize(1280, 800, 640)) === JSON.stringify({ width: 640, height: 400 }) && JSON.stringify(fitSize(100, 50, 640)) === JSON.stringify({ width: 100, height: 50 }));
  const base = frame(320, 200);
  const th = thumbnail(base);
  check("thumbnail is 96x60", th.width === 96 && th.height === 60 && th.data.length === 96 * 60);
  const changed = paint(base, 40, 40, 80, 60, 0);
  check("diffScore reports change", diffScore(th, thumbnail(changed)) > 10);
  const rect = movedRect(base, changed, 6);
  check("movedRect returns the changed box", Boolean(rect && rect[0] === 40 && rect[1] === 40 && rect[2] === 80 && rect[3] === 60), JSON.stringify(rect));
  check("resizeGray preserves dimensions", resizeGray(base, 160, 100).width === 160);

  console.log("\n2. ChangeGate: identical frames, heartbeat, local change, caret");
  {
    resetModelTelemetryForTests();
    const gate = new ChangeGate(1.5, 2000);
    const first = gate.check(base, 1000);
    check("first frame is kept with whole-frame rect", first.keep && first.changed && first.rect.join(",") === "0,0,320,200");
    const same = gate.check(base, 1200);
    check("identical frame before heartbeat is skipped", !same.keep && !same.changed && same.score === 0);
    const beat = gate.check(base, 3100);
    check("heartbeat keeps an unchanged frame without claiming change", beat.keep && !beat.changed && gate.skipped === 1);
    const local = paint(base, 100, 80, 40, 20, 20);
    const small = gate.check(local, 3200);
    check("a small local change is detected by cell check", small.keep && small.changed && small.rect.length === 4);
    // Caret-shaped blink: 2x10 pixels only.
    const caret = paint(base, 100, 80, 2, 10, 30);
    gate.check(base, 3300); // baseline at base
    const blink = gate.check(caret, 3350);
    check("a caret-shaped blink is not a change", !blink.changed, `changed=${blink.changed} rect=${JSON.stringify(blink.rect)}`);
    const typed = paint(base, 100, 80, 8, 12, 20);
    const typedResult = gate.check(typed, 3400);
    check("typed characters are a real change", typedResult.changed);
    check("gate counters are tracked", gate.checks >= 7 && gate.kept >= 3 && gate.changedCount >= 3);
    const tel = getModelTelemetry();
    check("frames are captured locally and never uploaded or sent to vision", tel.framesCaptured >= 7 && tel.framesUploaded === 0 && tel.visionCalls === 0, JSON.stringify(tel));
  }

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}
main();
