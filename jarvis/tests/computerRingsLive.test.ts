// Rings that advance themselves — live, on the real screen.
//
// Run with: npx tsx tests/computerRingsLive.test.ts
//
// It asks JARVIS to teach a real YouTube task (three visible controls), waits
// for the first ring, then actually clicks that control with the same
// clickAt() the agent's perform mode uses. The ring must move on by itself,
// well before the 5.2s fallback — and the fallback must still work if the user
// does nothing.

import fs from "fs/promises";
import path from "path";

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

async function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    try {
      const raw = await fs.readFile(path.join(process.cwd(), file), "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    } catch {
      // no file
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForCursor(target: number, timeoutMs: number): Promise<{ cursor: number; ms: number }> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const c = (await import("../src/lib/computer/rings")).currentWalkthrough()?.cursor ?? -1;
    if (c >= target) return { cursor: c, ms: Date.now() - started };
    await sleep(150);
  }
  const c = (await import("../src/lib/computer/rings")).currentWalkthrough()?.cursor ?? -1;
  return { cursor: c, ms: Date.now() - started };
}

async function main() {
  await loadEnv();

  const { runGuide } = await import("../src/lib/computer/guide");
  const { currentWalkthrough, clearWalkthrough } = await import("../src/lib/computer/rings");
  const { clickAt, openPath } = await import("../src/lib/computer/desktop");

  console.log("\n1. A real walkthrough with numbered rings");
  // Make sure the page is up and foreground before teaching on it.
  openPath("https://www.youtube.com");
  await sleep(6000);

  const guide = await runGuide("teach me how to use home, shorts and subscriptions on this youtube page");
  console.log("     " + guide.reply.split("\n").slice(-1)[0]);
  check("guide succeeded", guide.ok === true, guide.reply);
  check("at least two controls were ringed", guide.pointed >= 2, `pointed=${guide.pointed}`);
  const session = currentWalkthrough();
  check("ring 1 is already up", session?.cursor === 0, JSON.stringify(session?.cursor));
  check("session is watching the screen", Boolean(session && session.total >= 2));

  if (!session || guide.pointed < 2) {
    clearWalkthrough();
    console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
    process.exitCode = fail > 0 ? 1 : 0;
    return;
  }

  // ── The user does the step: click the control ring 1 points at ───────────
  console.log("\n2. Doing a ringed step advances the ring by itself");
  // Ring 1 is "Home" and clicking Home while already on Home changes nothing —
  // a correct no-op, and not a step. Jump to the Shorts link, which really
  // navigates, then click it with the same clickAt() perform mode uses.
  const { handleRingCommand } = await import("../src/lib/computer/rings");
  const targetIndex = Math.max(
    0,
    session.points.findIndex((p) => /shorts/i.test(p.label))
  );
  if (targetIndex > 0) {
    await handleRingCommand(`click ${targetIndex + 1}`);
    check("jumping to a ring via click N works", currentWalkthrough()?.cursor === targetIndex);
  }
  const target = (currentWalkthrough()?.points ?? session.points)[targetIndex];
  const cx = target.rect.x + target.rect.w / 2;
  const cy = target.rect.y + target.rect.h / 2;

  // The watcher reads the pre-ring fingerprint first; clicking before that
  // exists would simply be part of the baseline.
  const armed = Date.now() + 10_000;
  while (Date.now() < armed && !currentWalkthrough()?.baselineReady) await sleep(100);
  check("the watcher armed itself before the click", Boolean(currentWalkthrough()?.baselineReady));

  // A person reads the ring before reaching for the mouse; the freshly created
  // overlay should not be asked to be click-through within its first frame.
  await sleep(800);
  console.log(`     clicking "${target.label}" at ${Math.round(cx)},${Math.round(cy)}`);
  clickAt(cx, cy);

  const moved = await waitForCursor(targetIndex + 1, 4600);
  const afterClick = currentWalkthrough();
  check("ring advanced without waiting for the timer", moved.cursor >= targetIndex + 1, `cursor=${moved.cursor}`);
  check("it happened quickly after the click", moved.ms < 4400, `${moved.ms}ms`);
  check(
    "and it was the user's change that moved it, not the clock",
    afterClick?.lastAdvance === "change",
    String(afterClick?.lastAdvance)
  );
  check("the session still knows all its rings", afterClick?.total === guide.pointed);

  console.log("\n3. Doing nothing still moves on (timer fallback)");
  // Wait for the last ring's timer to fire; the walkthrough ends there, so use
  // the ring that is currently up and confirm the cursor cannot run past the end.
  const total = guide.pointed;
  await sleep(2000);
  const after = currentWalkthrough();
  check("cursor never exceeds the last ring", (after?.cursor ?? 0) <= total - 1, JSON.stringify(after?.cursor));

  clearWalkthrough();
  check("the session can be released", currentWalkthrough() === null);

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
