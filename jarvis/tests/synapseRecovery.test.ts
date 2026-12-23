/**
 * Failure classification, bounded recovery policy, and learning-map checks.
 * Pure and local: no model, no network, no desktop side effects.
 */

import {
  classifyFailure,
  shouldRetryWithFreshObservation,
  strategyForTool,
} from "../src/lib/synapse/recovery";
import { runTaskGraph } from "../src/lib/synapse/orchestrator";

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
  console.log("\n1. Failure classification from real router error messages");
  const focusChange = classifyFailure("Focus changed. Bring chrome forward and retry.");
  check("focus change is environmental and recoverable", focusChange.category === "environmental_change" && focusChange.recoverable, JSON.stringify(focusChange));

  const background = classifyFailure("chrome is open in the background. Select its taskbar icon to bring it forward.");
  check("background window is environmental", background.category === "environmental_change" && background.recoverable);

  const missingApp = classifyFailure("Couldn't locate frobnitz in the installed app directories.");
  check("missing app is classified as missing_application", missingApp.category === "missing_application" && !missingApp.recoverable, JSON.stringify(missingApp));

  const noMatch = classifyFailure('No exact accessible match in chrome. Visible controls include Back, New Tab. Which one?');
  check("unmatched control is incorrect_target and not auto-retried", noMatch.category === "incorrect_target" && !noMatch.recoverable, JSON.stringify(noMatch));

  const privacy = classifyFailure("This window is excluded from screen awareness.");
  check("excluded window is permission_restriction", privacy.category === "permission_restriction" && !privacy.recoverable);

  const provider = classifyFailure("Free inference is busy or rate limited. Retry later. Local controls are still available.");
  check("rate limit is provider_failure", provider.category === "provider_failure" && !provider.recoverable);

  const clarify = classifyFailure("Which song or artist should I search for in Spotify?");
  check("clarification is ambiguous_objective", clarify.category === "ambiguous_objective", JSON.stringify(clarify));

  const unverified = classifyFailure("Windows did not confirm mute state.");
  check("failed readback is verification_failure", unverified.category === "verification_failure", JSON.stringify(unverified));

  const timeout = classifyFailure("YouTube took too long. Check your connection and try again.");
  check("timeout is unsupported_operation", timeout.category === "unsupported_operation");

  const unknown = classifyFailure("Something unexpected happened.");
  check("unknown error still gets a bounded category and reason", unknown.category === "unsupported_operation" && unknown.reason.length > 0 && !unknown.recoverable);

  console.log("\n2. Bounded recovery policy (one fresh-observation retry, safe steps only)");
  check("read step may retry after environment change", shouldRetryWithFreshObservation("interaction", focusChange));
  check("folder navigation may retry after environment change", shouldRetryWithFreshObservation("folder_open", background));
  check("write step is never retried", !shouldRetryWithFreshObservation("file_organize", focusChange));
  check("note write is never retried", !shouldRetryWithFreshObservation("note", focusChange));
  check("drawing is never retried", !shouldRetryWithFreshObservation("sketch", focusChange));
  check("provider failure is never retried", !shouldRetryWithFreshObservation("interaction", provider));
  check("wrong target is never retried identically", !shouldRetryWithFreshObservation("interaction", noMatch));

  console.log("\n3. Experience strategy mapping for router capabilities");
  check("filesystem tools map to filesystem", strategyForTool("folder_open") === "filesystem" && strategyForTool("file_query") === "filesystem");
  check("UI tools map to uia", strategyForTool("interaction") === "uia" && strategyForTool("control") === "uia");
  check("browser tools map to playwright", strategyForTool("media_discover") === "playwright");
  check("app launch maps to native_api", strategyForTool("app_open") === "native_api");

  console.log("\n4. Graph preserves completed work when one node fails");
  const order: string[] = [];
  const results = await runTaskGraph([
    { id: "ok", run: async () => { order.push("ok"); return "done"; } },
    { id: "bad", run: async () => { throw new Error("Focus changed. Bring chrome forward and retry."); } },
    { id: "later", dependsOn: ["ok"], run: async () => { order.push("later"); return "after-ok"; } },
    { id: "depends-bad", dependsOn: ["bad"], run: async () => { order.push("should-not-run"); return "x"; } },
  ]);
  check("independent completed node kept", results.get("ok")?.status === "completed" && results.get("ok")?.result === "done");
  check("failed node reports its classified error", results.get("bad")?.status === "failed" && classifyFailure(results.get("bad")?.error || "").category === "environmental_change");
  check("node depending on completed node still runs", results.get("later")?.status === "completed");
  check("node depending on failed node is cancelled", results.get("depends-bad")?.status === "cancelled" && !order.includes("should-not-run"));

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
