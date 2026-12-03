// Long, complex code: does the real-editor pipeline survive a file nobody would
// hand-type?
//
// Run with: npx tsx tests/computerLongCode.test.ts
//
// This asks for a multi-route API with auth, validation and error handling,
// then checks the file that actually ended up on disk after JARVIS typed and
// saved it in a real editor.

import fs from "fs/promises";
import os from "os";
import path from "path";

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

async function main() {
  await loadEnv();
  const { writeCodeToEditor } = await import("../src/lib/computer/code");

  const dir = path.join(os.tmpdir(), "jarvis_longcode_test");
  await fs.mkdir(dir, { recursive: true });

  const goal = [
    "A complete production-style TypeScript Express API for a task manager.",
    "Include: typed models and an in-memory repository, JWT auth middleware,",
    "a request-validation helper with per-field error messages, a central error",
    "handler, request logging, CORS setup, and full CRUD routes for tasks plus",
    "register/login routes with password hashing. Add brief comments.",
  ].join(" ");

  console.log("Generating and typing a large file…");
  const started = Date.now();
  const result = await writeCodeToEditor(goal, { language: "typescript", path: dir });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  check("pipeline reported success", result.ok === true, result.reply.slice(0, 200));
  check("file exists", Boolean(result.file), JSON.stringify(result));
  if (!result.file) return;

  const code = await fs.readFile(result.file, "utf8").catch(() => "");
  check("file is large (1500+ chars)", code.length >= 1500, String(code.length));
  check("typed rather than silently written", result.visible === true, `typed=${result.typed}`);
  check("content verified against the draft", result.verified === true);
  check("has auth middleware", /auth/i.test(code));
  check("has error handling", /catch|error/i.test(code));
  check("has routes", /(app|router)\.(get|post|put|delete|patch)/i.test(code));
  check("balanced braces", (code.match(/\{/g)?.length ?? 0) === (code.match(/\}/g)?.length ?? 0));

  const lines = code.split("\n").length;
  console.log(`\n  file: ${result.file}`);
  console.log(`  ${code.length} chars, ${lines} lines, typed ${result.typed} chars in ${seconds}s`);
  console.log(`\n  head:\n${code.split("\n").slice(0, 12).join("\n")}`);
  console.log(`\n  reply: ${result.reply}`);

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
