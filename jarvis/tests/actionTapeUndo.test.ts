// Action tape undo — pure planning + real filesystem executors (temp dirs).
//
// Run with:  npx tsx tests/actionTapeUndo.test.ts

import fs from "fs";
import os from "os";
import path from "path";
import {
  buildUndoPlan,
  describeUndoPlan,
  findLatestReversible,
  parseUndoRequest,
  type TapeEntry,
} from "../src/lib/actiontape/tape";
import { runExecutor } from "../src/lib/actiontape/execute";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${name}`);
  } else {
    failed++;
    console.error(`  \u2717 ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
function section(title: string) {
  console.log(`\n${title}`);
}

const NOW = Date.now();
const MIN = 60_000;

function entry(over: Partial<TapeEntry> & { id: string }): TapeEntry {
  return {
    kind: "file_move",
    label: `Action ${over.id}`,
    status: "applied",
    source: "test",
    at: NOW - 1000,
    undo: { executor: "fs_move_back", payload: { moves: [] } },
    ...over,
  };
}

/* ------------------------------ parsing ------------------------------ */

section("parseUndoRequest");
{
  check("plain undo is latest only", parseUndoRequest("undo")?.onlyLatest === true);
  check("undo that parses", parseUndoRequest("undo that") !== null);
  check("non-undo text returns null", parseUndoRequest("open the browser") === null);
  const last3 = parseUndoRequest("undo the last 3 actions");
  check("undo the last 3 actions → count 3", last3?.count === 3 && last3?.onlyLatest === false, JSON.stringify(last3));
  const window = parseUndoRequest("undo what I did 10 minutes ago");
  check("10 minutes ago → sinceMinutes 10", window?.sinceMinutes === 10 && window?.onlyLatest === false, JSON.stringify(window));
  const hours = parseUndoRequest("undo what I did 2 hours ago");
  check("2 hours ago → sinceMinutes 120", hours?.sinceMinutes === 120, JSON.stringify(hours));
  const everything = parseUndoRequest("undo everything");
  check("undo everything → no limits", everything?.onlyLatest === false && everything?.count === undefined && everything?.sinceMinutes === undefined);
}

/* ------------------------------ planning ------------------------------ */

section("buildUndoPlan");
{
  const entries = [
    entry({ id: "a", at: NOW - 5 * MIN, label: "Moved A" }),
    entry({ id: "b", at: NOW - 2 * MIN, label: "Moved B" }),
    entry({ id: "c", at: NOW - 1 * MIN, label: "Moved C" }),
  ];
  const latest = buildUndoPlan(entries, { onlyLatest: true }, NOW);
  check("onlyLatest picks newest first", latest.steps.length === 1 && latest.steps[0].entry.id === "c");

  const three = buildUndoPlan(entries, { onlyLatest: false, count: 3 }, NOW);
  check("count 3 → newest first order", three.steps.map((s) => s.entry.id).join(",") === "c,b,a", three.steps.map((s) => s.entry.id).join(","));

  const skippedUndone = buildUndoPlan(
    [entry({ id: "x", status: "undone" }), entry({ id: "y", at: NOW - 2000 })],
    { onlyLatest: true },
    NOW
  );
  check("already-undone newest is skipped, next runs", skippedUndone.steps.length === 1 && skippedUndone.steps[0].entry.id === "y");

  const irreversible = buildUndoPlan(
    [entry({ id: "mail", kind: "email_send", undo: undefined, label: "Sent email" }), entry({ id: "old" })],
    { onlyLatest: true },
    NOW
  );
  check("irreversible newest blocks reaching older entries", irreversible.steps.length === 0 && irreversible.skipped.length === 1 && irreversible.skipped[0].reason.includes("irreversible"));

  const byId = buildUndoPlan(entries, { onlyLatest: false, entryId: "b" }, NOW);
  check("entryId targets just that entry", byId.steps.length === 1 && byId.steps[0].entry.id === "b");

  const byKind = buildUndoPlan(
    [entry({ id: "m", at: NOW - 1000 }), entry({ id: "o", kind: "file_organize", at: NOW - 2000 })],
    { onlyLatest: true, kind: "file_organize" },
    NOW
  );
  check("kind filter selects only matching kind", byKind.steps.length === 1 && byKind.steps[0].entry.id === "o");

  const expired = buildUndoPlan(
    [entry({ id: "old", at: NOW - 8 * 86_400_000 })],
    { onlyLatest: true },
    NOW
  );
  check("entry older than 7 days is skipped as too old", expired.steps.length === 0 && expired.skipped[0].reason === "too old to undo", JSON.stringify(expired.skipped));

  const failedUndo = buildUndoPlan(
    [entry({ id: "bad", status: "undo_failed" }), entry({ id: "next", at: NOW - 3000 })],
    { onlyLatest: true },
    NOW
  );
  check("failed undo entry is skipped for next", failedUndo.steps.length === 1 && failedUndo.steps[0].entry.id === "next");

  const window = buildUndoPlan(entries, { onlyLatest: false, sinceMinutes: 3 }, NOW);
  check("time window keeps only recent entries", window.steps.map((s) => s.entry.id).join(",") === "c,b", window.steps.map((s) => s.entry.id).join(","));

  const opened = entry({
    id: "app",
    kind: "app_open",
    label: "Opened Spotify",
    undo: { executor: "app_close", payload: { app: "spotify", hwnd: 123 } },
  });
  const appPlan = buildUndoPlan([opened], { onlyLatest: true }, NOW);
  check("opened app is undoable", appPlan.steps.length === 1 && appPlan.steps[0].entry.id === "app");
}

section("findLatestReversible + describeUndoPlan");
{
  const list = [
    entry({ id: "x", status: "undone", at: NOW - 500 }),
    entry({ id: "mail", kind: "email_send", undo: undefined, at: NOW - 1000 }),
    entry({ id: "m", at: NOW - 2000, label: "Moved report.pdf" }),
  ];
  check("skips undone and irreversible entries", findLatestReversible(list, NOW)?.id === "m");
  const plan = buildUndoPlan(list, { onlyLatest: false, sinceMinutes: 60 }, NOW);
  check("describeUndoPlan names the actions", describeUndoPlan(plan).includes("Moved report.pdf"));
}

/* ------------------------------ executors ------------------------------ */

const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tape-test-"));
function p(...parts: string[]): string {
  return path.join(root, ...parts);
}

(async () => {
  section("executor fs_move_back");
  {
    const from = p("docs", "a.txt");
    const to = p("archive", "a.txt");
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, "hello");
    const res = await runExecutor(
      entry({ id: "mv", undo: { executor: "fs_move_back", payload: { moves: [{ from, to }] } } })
    );
    check("file moved back to original path", res.ok && fs.existsSync(from) && !fs.existsSync(to), JSON.stringify(res));
    check("reports 1 restored", res.done === 1 && res.failed === 0);
  }

  section("executor fs_move_back — collision");
  {
    const from = p("docs", "b.txt");
    const to = p("archive", "b.txt");
    fs.mkdirSync(path.dirname(from), { recursive: true });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(from, "new content");
    fs.writeFileSync(to, "moved content");
    const res = await runExecutor(
      entry({ id: "mv2", undo: { executor: "fs_move_back", payload: { moves: [{ from, to }] } } })
    );
    check("refuses to overwrite an existing file", !res.ok && res.failed === 1);
    check("both files stay in place", fs.readFileSync(from, "utf8") === "new content" && fs.readFileSync(to, "utf8") === "moved content");
  }

  section("executor fs_move_back — missing source");
  {
    const from = p("docs", "gone.txt");
    const to = p("archive", "gone.txt");
    const res = await runExecutor(
      entry({ id: "mv3", undo: { executor: "fs_move_back", payload: { moves: [{ from, to }] } } })
    );
    check("missing moved file fails cleanly", !res.ok && res.failed === 1 && res.errors[0].includes("Can't find"));
  }

  section("executor fs_remove_created");
  {
    const file = p("created.txt");
    fs.writeFileSync(file, "code");
    const res = await runExecutor(
      entry({ id: "cr", kind: "file_create", undo: { executor: "fs_remove_created", payload: { path: file } } })
    );
    check("created file removed", res.ok && !fs.existsSync(file), JSON.stringify(res));

    const changed = p("changed.txt");
    fs.writeFileSync(changed, "new text");
    const crypto = await import("crypto");
    const oldHash = crypto.createHash("sha256").update("old text").digest("hex");
    const res2 = await runExecutor(
      entry({ id: "cr2", undo: { executor: "fs_remove_created", payload: { path: changed, sha256: oldHash } } })
    );
    check("changed file is not removed", !res2.ok && fs.existsSync(changed) && res2.summary.includes("changed"));

    const folder = p("empty-folder");
    fs.mkdirSync(folder);
    const res3 = await runExecutor(
      entry({ id: "cr3", kind: "dir_create", undo: { executor: "fs_remove_created", payload: { path: folder, directory: true } } })
    );
    check("empty created folder removed", res3.ok && !fs.existsSync(folder));

    const full = p("full-folder");
    fs.mkdirSync(full);
    fs.writeFileSync(path.join(full, "keep.txt"), "x");
    const res4 = await runExecutor(
      entry({ id: "cr4", kind: "dir_create", undo: { executor: "fs_remove_created", payload: { path: full, directory: true } } })
    );
    check("non-empty folder is left in place", !res4.ok && fs.existsSync(full) && res4.errors.length > 0);
  }

  section("executor fs_restore_backup");
  {
    const original = p("deleted", "photo.jpg");
    const backup = p("backups", "bk1", "photo.jpg");
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, "image-bytes");
    const res = await runExecutor(
      entry({ id: "del", kind: "file_delete", undo: { executor: "fs_restore_backup", payload: { backupPath: backup, originalPath: original } } })
    );
    check("deleted file restored from backup", res.ok && fs.readFileSync(original, "utf8") === "image-bytes", JSON.stringify(res));
    check("backup removed after restore", !fs.existsSync(backup));

    const original2 = p("deleted2", "note.txt");
    const backup2 = p("backups", "bk2", "note.txt");
    fs.mkdirSync(path.dirname(backup2), { recursive: true });
    fs.writeFileSync(backup2, "backup");
    fs.mkdirSync(path.dirname(original2), { recursive: true });
    fs.writeFileSync(original2, "user-made replacement");
    const res2 = await runExecutor(
      entry({ id: "del2", kind: "file_delete", undo: { executor: "fs_restore_backup", payload: { backupPath: backup2, originalPath: original2 } } })
    );
    check("restore refuses to overwrite", !res2.ok && fs.readFileSync(original2, "utf8") === "user-made replacement" && fs.existsSync(backup2));
  }

  section("executor edge cases");
  {
    const res = await runExecutor(entry({ id: "irr", undo: undefined }));
    check("irreversible entry returns a clear failure", !res.ok && res.errors[0] === "irreversible");
    const noop = await runExecutor(entry({ id: "n", undo: { executor: "noop", payload: {} } }));
    check("noop succeeds", noop.ok);
    const noWindow = await runExecutor(
      entry({ id: "app", kind: "app_open", undo: { executor: "app_close", payload: { app: "spotify" } } })
    );
    const expectedNoWindowErr = process.platform === "win32" ? "no window" : "not windows";
    check("app_close without a window handle fails cleanly", !noWindow.ok && noWindow.errors[0] === expectedNoWindowErr, JSON.stringify(noWindow));
  }

  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
