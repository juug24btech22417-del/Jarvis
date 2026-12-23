/**
 * Objective coverage, recovery policy for new primitives, model binding, and
 * experience-driven strategy selection. Pure and local.
 */
import { bindActions, PlanIssue } from "../src/lib/synapse/contextPlan";
import {
  canReplanGrounding,
  classifyFailure,
  shouldRetryWithFreshObservation,
  uncoveredObjectives,
} from "../src/lib/synapse/recovery";
import { rankStrategyCandidates, type ExperienceEntry } from "../src/lib/synapse/experience";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.log(`  \u2717 ${name}${detail ? ` — ${JSON.stringify(detail)}` : ""}`);
  }
}

function main() {
  console.log("\n1. Objective coverage");
  const steps2 = [
    { tool: "focus", input: "clock" },
    { tool: "interaction", input: JSON.stringify({ app: "clock", operation: "expand", label: "navigation menu" }) },
    { tool: "interaction", input: JSON.stringify({ app: "clock", operation: "locate", label: "Timer tab" }) },
  ];
  const ok2 = uncoveredObjectives("Switch to Windows Clock, expand the navigation menu and find the Timer tab", steps2);
  check("all three clauses map to their steps", ok2.length === 0, ok2);
  const missing = uncoveredObjectives("Switch to Windows Clock and find the Timer tab", [steps2[0]]);
  check("an omitted objective is reported", missing.length === 1 && /Timer/i.test(missing[0]), missing);
  const typeCovered = uncoveredObjectives("Type display into the Search box in Settings", [
    { tool: "interaction", input: JSON.stringify({ app: "settings", operation: "type", label: "Search box", text: "display" }) },
  ]);
  check("a type objective is covered by an interaction type step", typeCovered.length === 0, typeCovered);
  const calc = uncoveredObjectives("Calculate 6 times 7 and open Calculator", [
    { tool: "math_eval", input: "6*7" },
    { tool: "app_open", input: "calculator" },
  ]);
  check("arithmetic and app clauses map independently", calc.length === 0, calc);
  const empty = uncoveredObjectives("Do something unclear", []);
  check("no steps leaves the request uncovered", empty.length === 1, empty);

  console.log("\n2. Recovery policy for mutating primitives");
  const env = classifyFailure("Focus changed. Bring Calculator forward and retry.");
  check("environmental change is still recoverable", env.recoverable && env.category === "environmental_change", env);
  check("safe locate can retry after environmental change", shouldRetryWithFreshObservation("interaction", env, "locate"));
  check("click never auto-retries", !shouldRetryWithFreshObservation("interaction", env, "click"));
  check("type never auto-retries", !shouldRetryWithFreshObservation("interaction", env, "type"));
  check("scroll can retry after environmental change", shouldRetryWithFreshObservation("interaction", env, "scroll"));
  const wrong = classifyFailure("No exact accessible match in Clock.");
  check("missing control is incorrect_target", wrong.category === "incorrect_target", wrong);
  const noOcr = classifyFailure("No OCR match for Timer in Clock.");
  check("OCR miss is classified incorrect_target", noOcr.category === "incorrect_target", noOcr);
  check("grounding can replan on a missing target", canReplanGrounding("interaction", "locate", wrong));
  check("grounding cannot replan a write", !canReplanGrounding("note", undefined, wrong));

  console.log("\n3. Model schema binding for new primitives");
  const click = bindActions([{ op: "clickControl", label: "Seven", app: "Calculator" }], "Click the Seven button in Calculator", "none");
  check("clickControl binds to an interaction click step", click[0]?.tool === "interaction" && JSON.parse(click[0].input).operation === "click", click);
  const type = bindActions([{ op: "typeText", text: "display", label: "Search box", app: "Settings" }], "Type display into the Search box in Settings", "none");
  check("typeText binds to an interaction type step", type[0]?.tool === "interaction" && JSON.parse(type[0].input).text === "display", type);
  const scroll = bindActions([{ op: "scrollView", direction: "down", app: "Settings" }], "Scroll down in Settings", "none");
  check("scrollView binds to an interaction scroll step", scroll[0]?.tool === "interaction" && JSON.parse(scroll[0].input).direction === "down", scroll);
  let blocked = false;
  try {
    bindActions([{ op: "clickControl", label: "Delete", app: "Calculator" }], "Click the Delete button in Calculator", "none");
  } catch (e) {
    blocked = e instanceof PlanIssue;
  }
  check("dangerous model click is rejected before execution", blocked);
  let ungrounded = false;
  try {
    bindActions([{ op: "typeText", text: "other", label: "Search box", app: "Settings" }], "Type display into the Search box in Settings", "none");
  } catch (e) {
    ungrounded = e instanceof PlanIssue;
  }
  check("ungrounded model text is rejected", ungrounded);

  console.log("\n4. Verified experiences change strategy order");
  const base = { app: "ApplicationFrameHost", intentCategory: "ui_click", model: undefined } as const;
  const entries: ExperienceEntry[] = [
    ...Array.from({ length: 4 }, (_, i) => ({ ...base, id: "a" + i, strategy: "uia" as const, ok: false, durationMs: 900, at: i })),
    ...Array.from({ length: 4 }, (_, i) => ({ ...base, id: "b" + i, strategy: "vision_mouse" as const, ok: true, durationMs: 250, at: i + 10 })),
  ];
  const ranked = rankStrategyCandidates(entries, "applicationframehost", "ui_click", ["uia", "vision_mouse"], 10);
  check("previously failing UIA falls behind successful OCR for the same app/category", ranked[0].strategy === "vision_mouse", ranked);
  const cold = rankStrategyCandidates([], "calculator", "ui_click", ["uia", "vision_mouse"], 10);
  check("cold start still prefers deterministic UIA first", cold[0].strategy === "uia", cold);
  const otherApp = rankStrategyCandidates(entries, "notepad", "ui_click", ["uia", "vision_mouse"], 10);
  check("learning from one app does not force another app to OCR first", otherApp[0].strategy === "uia", otherApp);

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

try {
  main();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
}
