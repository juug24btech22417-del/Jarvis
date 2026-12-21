/**
 * End-to-end check for action-tape undo.
 *
 * Talks to a running JARVIS server over HTTP, performs real file actions on a
 * temp folder under the user profile, and checks that undo (API + orb chip)
 * puts the files back. Also drives the /orb page in headless Chromium.
 *
 *   JARVIS_BASE_URL=http://127.0.0.1:3000 node scripts/e2e-undo.mjs
 */

import { chromium } from "playwright";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.JARVIS_BASE_URL || "http://127.0.0.1:3000";
const STAMP = Date.now();
const root = path.join(os.homedir(), `undo-e2e-${STAMP}`);
fs.mkdirSync(root, { recursive: true });

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, init) {
  const res = await fetch(BASE + pathname, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // non-JSON
  }
  return { status: res.status, body };
}

const manage = async (payload) =>
  (await api("/api/files/manage", { method: "POST", body: JSON.stringify(payload) })).body;
const undo = async (payload) =>
  (await api("/api/action-tape/undo", { method: "POST", body: JSON.stringify(payload) })).body;
const tape = async (limit = 10) => (await api(`/api/action-tape?limit=${limit}`)).body;

async function waitHealthy() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE + "/api/health");
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(1500);
  }
  return false;
}

const file = (name) => path.join(root, name);

const healthy = await waitHealthy();
check("server is reachable", healthy, BASE);
if (!healthy) process.exit(1);

try {
  /* ── 1. Single file rename → undo ─────────────────────────────────── */
  console.log("\n1. Rename one file, undo it");
  fs.writeFileSync(file("a.txt"), "alpha");
  const rename = await manage({ action: "rename", sourcePath: file("a.txt"), targetName: "b.txt" });
  check("rename succeeds", rename?.ok === true, JSON.stringify(rename));
  check("file is renamed on disk", fs.existsSync(file("b.txt")) && !fs.existsSync(file("a.txt")));

  const tapeAfterRename = await tape(5);
  const latestRename = tapeAfterRename?.latest;
  check(
    "tape shows the rename as latest reversible action",
    latestRename?.kind === "file_move" && latestRename?.label === "Renamed a.txt to b.txt" && latestRename?.reversible === true,
    JSON.stringify(latestRename)
  );

  const undoRename = await undo({});
  check("single undo runs without confirm", undoRename?.status === "done" && undoRename?.ok === true, JSON.stringify(undoRename));
  check("reply names the undo", /Undone: Renamed a.txt to b.txt/.test(undoRename?.message || ""), undoRename?.message);
  check("file is back at its old name", fs.existsSync(file("a.txt")) && !fs.existsSync(file("b.txt")));
  check("file content is intact", fs.readFileSync(file("a.txt"), "utf8") === "alpha");

  const tapeAfterUndo = await tape(5);
  const undoneEntry = tapeAfterUndo?.entries?.find((e) => e.id === latestRename?.id);
  check("tape marks the entry undone", undoneEntry?.status === "undone", JSON.stringify(undoneEntry));

  /* ── 2. Delete → restore from backup ──────────────────────────────── */
  console.log("\n2. Delete one file, undo restores it");
  fs.writeFileSync(file("c.txt"), "keep-me");
  const del = await manage({ action: "delete", sourcePath: file("c.txt") });
  check("delete succeeds", del?.ok === true, JSON.stringify(del));
  check("file is gone from disk", !fs.existsSync(file("c.txt")));
  const tapeAfterDelete = await tape(5);
  check(
    "tape shows the delete as undoable",
    tapeAfterDelete?.latest?.kind === "file_delete" && tapeAfterDelete?.latest?.reversible === true,
    JSON.stringify(tapeAfterDelete?.latest)
  );
  const undoDelete = await undo({});
  check("delete undo succeeds", undoDelete?.status === "done", JSON.stringify(undoDelete));
  check("deleted file is restored", fs.existsSync(file("c.txt")) && fs.readFileSync(file("c.txt"), "utf8") === "keep-me");

  /* ── 3. Create folder → undo removes it ───────────────────────────── */
  console.log("\n3. Create a folder, undo removes it");
  const newFolder = `undo-e2e-folder-${STAMP}`;
  const mk = await manage({ action: "create_folder", folderName: newFolder, parentDir: root });
  check("folder created", mk?.ok === true && fs.existsSync(file(newFolder)), JSON.stringify(mk));
  const undoFolder = await undo({});
  check("folder undo succeeds", undoFolder?.status === "done", JSON.stringify(undoFolder));
  check("created folder is removed", !fs.existsSync(file(newFolder)));

  /* ── 4. Two actions → preview then confirm ────────────────────────── */
  console.log("\n4. Two renames: preview first, then confirm");
  fs.writeFileSync(file("m1.txt"), "one");
  fs.writeFileSync(file("m2.txt"), "two");
  await manage({ action: "rename", sourcePath: file("m1.txt"), targetName: "m1r.txt" });
  await manage({ action: "rename", sourcePath: file("m2.txt"), targetName: "m2r.txt" });
  const preview = await undo({ text: "undo the last 2 actions" });
  check(
    "multi-action undo asks for confirmation",
    preview?.status === "needs_confirm" && preview?.plan?.steps?.length === 2,
    JSON.stringify(preview)
  );
  check(
    "nothing changed before confirm",
    fs.existsSync(file("m1r.txt")) && fs.existsSync(file("m2r.txt")) && !fs.existsSync(file("m1.txt"))
  );
  check("preview explains the plan", /This will undo 2 actions/.test(preview?.message || ""), preview?.message);

  const confirm = await undo({ text: "undo the last 2 actions", confirm: true, expected: preview.plan.steps.map(step => step.id) });
  check("confirmed undo succeeds", confirm?.status === "done", JSON.stringify(confirm));
  check(
    "both files are back",
    fs.existsSync(file("m1.txt")) && fs.existsSync(file("m2.txt")) && !fs.existsSync(file("m1r.txt")) && !fs.existsSync(file("m2r.txt"))
  );

  /* ── 5. Undo refuses to overwrite ─────────────────────────────────── */
  console.log("\n5. Blocked restore is reported, not overwritten");
  fs.writeFileSync(file("x.txt"), "v1");
  await manage({ action: "rename", sourcePath: file("x.txt"), targetName: "y.txt" });
  fs.writeFileSync(file("x.txt"), "blocker");
  const blocked = await undo({});
  check("undo reports failure", blocked?.status === "failed" && blocked?.ok === false, JSON.stringify(blocked));
  check("blocked message names the cause", /exists again/i.test(blocked?.message || ""), blocked?.message);
  check(
    "both files stay untouched",
    fs.readFileSync(file("x.txt"), "utf8") === "blocker" && fs.readFileSync(file("y.txt"), "utf8") === "v1"
  );
  fs.unlinkSync(file("x.txt"));

  /* ── 6. Orb UI: Undo chip + one tap ───────────────────────────────── */
  console.log("\n6. Orb page: Undo chip undoes the latest action");
  fs.writeFileSync(file("ui1.txt"), "ui");
  await manage({ action: "rename", sourcePath: file("ui1.txt"), targetName: "ui2.txt" });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 420, height: 640 } });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  try {
    await page.goto(BASE + "/orb", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForSelector("main.orb-surface", { timeout: 60_000 });
    await sleep(1500);

    // Open the composer: click the orb core (the island), then the Features sparkle.
    const island = page.locator(".jarvis-island");
    await island.waitFor({ state: "visible", timeout: 15_000 });
    const box = await island.boundingBox();
    if (box) await page.mouse.click(box.x + 30, box.y + box.height / 2);
    const mainUndo = page.locator('[data-orb-undo]');
    await mainUndo.waitFor({ state: "visible", timeout: 30_000 });
    const mainUndoTitle = await mainUndo.getAttribute("title");
    check("orb card shows a visible Undo button", /^Undo: Renamed ui1\.txt to ui2\.txt/.test(mainUndoTitle || ""), mainUndoTitle || "(no title)");
    await page.waitForSelector('button[title="Features"]', { timeout: 15_000 });
    await page.click('button[title="Features"]');
    const chip = page.locator('[data-chip="undo"]');
    await chip.waitFor({ state: "visible", timeout: 10_000 });
    const chipTitle = await chip.getAttribute("title");
    check("Undo chip shows the last action", /^Undo: Renamed ui1\.txt to ui2\.txt/.test(chipTitle || ""), chipTitle || "(no title)");

    await chip.click();
    await page.waitForSelector('[data-undo-tray]', { state: "detached", timeout: 15_000 }).catch(() => {});
    await page.waitForFunction(
      () => /Undone: Renamed ui1\.txt to ui2\.txt/.test(document.body.innerText || ""),
      null,
      { timeout: 15_000 }
    );
    const bodyText = await page.locator("main.orb-surface").innerText();
    check("orb shows the undo reply", /Undone: Renamed ui1\.txt to ui2\.txt/.test(bodyText), bodyText.slice(0, 200));
    check("UI undo put the file back", fs.existsSync(file("ui1.txt")) && !fs.existsSync(file("ui2.txt")));
    check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));
  } finally {
    await browser.close();
  }

  /* ── 7. Open an app through chat → undo closes it ─────────────────── */
  let notepadOpen = false;
  try {
    notepadOpen = execSync('tasklist /FI "IMAGENAME eq notepad.exe" /NH', { encoding: "utf8" })
      .toLowerCase()
      .includes("notepad.exe");
  } catch {
    notepadOpen = false;
  }
  if (notepadOpen) {
    console.log("\n7. Skipped app-open check (Notepad is already open)");
  } else {
    console.log("\n7. Open Notepad through chat, undo closes it");
    const chat = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({
        messages: [{ role: "user", content: "open notepad" }],
        requestId: `e2e-open-${STAMP}`,
        sessionId: "e2e_undo",
      }),
    });
    check("chat opens Notepad", chat.status === 200 && /notepad/i.test(String(chat.body?.content || "")), JSON.stringify(chat.body).slice(0, 200));
    const tapeAfterApp = await tape(3);
    check(
      "tape shows the opened app as latest reversible action",
      tapeAfterApp?.latest?.kind === "app_open" && /^Opened Notepad$/.test(tapeAfterApp?.latest?.label || ""),
      JSON.stringify(tapeAfterApp?.latest)
    );
    const undoApp = await undo({});
    let notepadStillOpen = true;
    try {
      notepadStillOpen = execSync('tasklist /FI "IMAGENAME eq notepad.exe" /NH', { encoding: "utf8" })
        .toLowerCase()
        .includes("notepad.exe");
    } catch {
      notepadStillOpen = false;
    }
    check(
      "undo closes the opened app",
      undoApp?.status === "done" && /Undone: Opened Notepad\./.test(undoApp?.message || "") && !notepadStillOpen,
      JSON.stringify(undoApp)
    );
    const tapeAfterAppUndo = await tape(3);
    const appEntry = tapeAfterAppUndo?.entries?.find((e) => e.id === tapeAfterApp?.latest?.id);
    check("tape marks the app entry undone", appEntry?.status === "undone", JSON.stringify(appEntry));
  }
} catch (e) {
  failed++;
  console.log(`FAIL  unexpected error — ${e?.stack || e}`);
} finally {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
