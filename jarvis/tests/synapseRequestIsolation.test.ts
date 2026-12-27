/**
 * Request isolation, correlation, selective cancellation and cleanup tests.
 */
import fs from "node:fs";
import {
  beginRequest,
  cancelRequest,
  cleanupExpiredRequests,
  acceptMemoryWrite,
  emergencyStopRequests,
  finishRequest,
  getRequestIsolationStats,
  getRequestScope,
  isModelResponseCurrent,
  isRequestActive,
  resetRequestIsolationForTests,
} from "../src/lib/synapse/requestIsolation";
import { clearEmergencyStop, EMERGENCY_STOP_FLAG, getTaskToken } from "../src/lib/synapse/cancellation";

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
const now = Date.now();

async function main() {
  resetRequestIsolationForTests();
  for (const f of [EMERGENCY_STOP_FLAG, EMERGENCY_STOP_FLAG + ".epoch"]) {
    try { fs.unlinkSync(f); } catch {}
  }
  console.log("\n1. New request supersedes old request and rejects late responses");
  {
    const oldScope = beginRequest({ requestId: "req-old", taskId: "req-old", sessionId: "s1", objective: "draw a house", now });
    check("old request starts active", isRequestActive("req-old", 1) && isModelResponseCurrent("req-old", 1, 1));
    const newScope = beginRequest({ requestId: "req-new", taskId: "req-new", sessionId: "s1", objective: "research github", now: now + 1 });
    check("old request is cancelled when a newer interactive request starts", oldScope.status === "cancelled" && oldScope.signal.aborted && oldScope.supersededBy === "req-new");
    check("old task token is cancelled", getTaskToken("req-old")?.status === "cancelled");
    check("old model response is rejected after supersession", !isModelResponseCurrent("req-old", 1, 2) && !isRequestActive("req-old", 1));
    check("new request is active and can run", newScope.status === "running" && isRequestActive("req-new", 1) && isModelResponseCurrent("req-new", 1, 1));
    check("old request cannot commit session memory", !acceptMemoryWrite("s1", "req-old"));
    check("new request can commit session memory", acceptMemoryWrite("s1", "req-new"));
    finishRequest("req-new", "completed");
    check("finished request is no longer current", !isRequestActive("req-new", 1));
  }

  console.log("\n2. Explicitly authorized concurrent tasks survive");
  {
    const a = beginRequest({ requestId: "req-par-a", taskId: "req-par-a", sessionId: "s2", objective: "task A", now, parallel: true });
    const b = beginRequest({ requestId: "req-par-b", taskId: "req-par-b", sessionId: "s2", objective: "task B", now: now + 1, parallel: true });
    check("parallel requests both stay active", a.status === "running" && b.status === "running" && isRequestActive("req-par-a", 1) && isRequestActive("req-par-b", 1));
    check("selective cancel stops only the named task", cancelRequest("req-par-a", "stop A") && a.status === "cancelled" && b.status === "running" && isRequestActive("req-par-b", 1));
    const interactive = beginRequest({ requestId: "req-int", taskId: "req-int", sessionId: "s2", objective: "interactive C", now: now + 2 });
    check("a normal new prompt does not cancel an authorized parallel task", interactive.status === "running" && b.status === "running");
    const stopped = emergencyStopRequests("test emergency stop");
    check("emergency stop cancels remaining request scopes", stopped.includes("req-int") && stopped.includes("req-par-b") && !isRequestActive("req-int", 1) && !isRequestActive("req-par-b", 1));
    clearEmergencyStop();
    try { fs.unlinkSync(EMERGENCY_STOP_FLAG + ".epoch"); } catch {}
  }

  console.log("\n3. Expired requests are cleaned up and obsolete responses rejected");
  {
    const expired = beginRequest({ requestId: "req-short", taskId: "req-short", sessionId: "s3", objective: "draw", ttlMs: 5, now });
    await new Promise((r) => setTimeout(r, 15));
    const removed = cleanupExpiredRequests(Date.now());
    check("expired running request is cancelled and removed", removed >= 1 && expired.status === "cancelled" && expired.signal.aborted);
    const next = beginRequest({ requestId: "req-next", taskId: "req-next", sessionId: "s3", objective: "research", now: Date.now() });
    check("delayed model output from expired request is rejected", !isModelResponseCurrent("req-short", 1, 3) && isModelResponseCurrent("req-next", 1, 1));
    check("stats track stale rejections and supersessions", getRequestIsolationStats().staleRejected > 0 && getRequestIsolationStats().superseded >= 1 && getRequestIsolationStats().expired >= 1);
    check("scope registry exposes the active request", getRequestScope("req-next")?.status === "running");
    finishRequest("req-next", "completed");
  }

  console.log("\n4. Plan revision validation");
  {
    const s = beginRequest({ requestId: "req-rev", taskId: "req-rev", sessionId: "s4", objective: "task", now });
    check("revision 1 is active", isModelResponseCurrent("req-rev", 1));
    check("a different revision is rejected", !isModelResponseCurrent("req-rev", 2));
    s.status = "running";
    finishRequest("req-rev", "completed");
  }

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
