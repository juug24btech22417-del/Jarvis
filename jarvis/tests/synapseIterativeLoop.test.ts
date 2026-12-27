/**
 * Freefall-derived iterative loop tests: observe -> reason -> grounded action
 * -> feedback -> re-observe -> replan, using injected observation/model/action
 * seams. No desktop input is injected by this test.
 */
import {
  LoopLineParser,
  buildLoopContext,
  parseLoopLine,
  sanitizeLoopModelContext,
  runIterativeLoop,
  type LoopDeps,
  type LoopElement,
  type LoopLine,
  type LoopObservation,
  type LoopOutcome,
  type LoopResult,
} from "../src/lib/synapse/iterativeLoop";
import { beginRequest, resetRequestIsolationForTests } from "../src/lib/synapse/requestIsolation";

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function* scripted(chunks: string[]) {
  for (const c of chunks) yield c;
}
function obs(elements: LoopElement[], title: string, changed: boolean): LoopObservation {
  return { app: "DemoApp", title, hwnd: 77, width: 1000, height: 700, elements, capturedAt: Date.now(), changed, changedRect: changed ? [0, 0, 100, 100] : [] };
}

async function main() {
  resetRequestIsolationForTests();
  console.log("\n1. Line parser and element table grounding");
  {
    const o = obs([{ id: 1, role: "button", name: "View menu", x: 10, y: 10, w: 80, h: 24 }], "Demo", false);
    const p1 = parseLoopLine('press #1', o);
    const p2 = parseLoopLine('press #9', o);
    const p3 = parseLoopLine('click 9999 9999', o);
    const p4 = parseLoopLine('type "hello world"', o);
    const p5 = parseLoopLine('some prose here', o);
    check("element press resolves against the observed table", p1?.kind === "line" && p1.verb === "click" && p1.element?.name === "View menu");
    check("unknown element id is rejected", p2?.kind === "rejected");
    check("out-of-bounds coordinate is rejected", p3?.kind === "rejected");
    check("quoted text is parsed", p4?.kind === "line" && p4.args.text === "hello world");
    check("unknown prose is ignored", p5 === null);
    const parser = new LoopLineParser();
    const out = [
      ...parser.feed('click #1\ntype "ab', o),
      ...parser.feed('c"\ndone "ok"\n', o),
    ];
    check("incremental parser emits complete lines only", out.length === 3 && out[1].kind === "line" && out[1].args.text === "abc" && out[2].kind === "line" && out[2].verb === "done");
    const ctx = buildLoopContext({ task: "Switch to compact view", observation: o, turn: 1, maxTurns: 6, confirmed: [], feedback: ["opened"], notes: ["n"] });
    check("context includes task, turn, element table and feedback", ctx.includes("Task: Switch to compact view") && ctx.includes("#1 button \"View menu\"") && ctx.includes("Feedback: opened") && ctx.includes("Turn 1 of 6"));
    const privateObs = obs([{ id: 1, role: "text", name: "C:\\x.txt https://a.co user@example.com", x: 10, y: 10, w: 80, h: 24 }], "secret.txt - Notepad", false);
    const safe = sanitizeLoopModelContext(buildLoopContext({ task: "Read C:\\Users\\dhruv\\secret\\plan.txt", observation: privateObs, turn: 1, maxTurns: 6, confirmed: [], feedback: [], notes: [] }));
    check("model context redacts paths, links, emails and @ coordinates", !/@|https?:|[A-Za-z]:\\|user@example/i.test(safe) && safe.includes("<local-path>") && safe.includes("<link>") && safe.includes("<email>") && safe.length <= 1500, safe.slice(0, 180));
  }

  console.log("\n2. Multi-turn loop discovers intermediate controls and replans");
  {
    const req = beginRequest({ requestId: "req-loop-1", taskId: "req-loop-1", sessionId: "loop1", objective: "switch this app to compact view", ttlMs: 60000 });
    const initial = obs([
      { id: 1, role: "button", name: "View menu", x: 10, y: 10, w: 80, h: 24 },
      { id: 2, role: "text", name: "Welcome", x: 200, y: 200, w: 100, h: 20 },
    ], "DemoApp - Home", false);
    const menuOpen = obs([
      { id: 1, role: "menuitem", name: "Compact layout", x: 10, y: 40, w: 120, h: 24 },
      { id: 2, role: "text", name: "Welcome", x: 200, y: 200, w: 100, h: 20 },
    ], "DemoApp - View menu open", true);
    const compact = obs([
      { id: 1, role: "text", name: "Compact mode active", x: 100, y: 100, w: 180, h: 20 },
    ], "DemoApp - Compact", true);
    let current = initial;
    const executed: LoopLine[] = [];
    const seenPrompts: string[] = [];
    const modelTurns = ['press #1\n', 'press #1\ndone "Switched to compact view"\n'];
    let turn = 0;
    const deps: Partial<LoopDeps> = {
      async observe() {
        return current;
      },
      stream(_system, user) {
        seenPrompts.push(user);
        return scripted([modelTurns[turn++] ?? 'say "no more"\n']);
      },
      async execute(line): Promise<LoopOutcome> {
        executed.push(line);
        if (line.element?.name === "View menu") {
          current = menuOpen;
          return { ok: true, verified: true, detail: "Invoked View menu" };
        }
        if (line.element?.name === "Compact layout") {
          current = compact;
          return { ok: true, verified: true, detail: "Invoked Compact layout" };
        }
        return { ok: false, verified: false, detail: "unexpected line" };
      },
    };
    const result = await runIterativeLoop("switch this app to compact view", {
      taskId: "req-loop-1", sessionId: "loop1", planRevision: 1, requestId: "req-loop-1", signal: req.signal, deps, maxTurns: 5,
    });
    check("loop ran two turns with observations before each", result.turns.length === 2 && result.observations === 2, `turns=${result.turns.length}`);
    check("model discovered the unrequested View menu action first", executed.length === 2 && executed[0].element?.name === "View menu" && executed[1].element?.name === "Compact layout");
    check("turn 2 received feedback from turn 1 and the new element table", seenPrompts[1].includes("Feedback:") && seenPrompts[1].includes("Compact layout") && seenPrompts[1].includes("View menu"));
    check("re-observation after action changed the visible state", result.turns[0].observation.title.includes("Home") && result.turns[1].observation.title.includes("View menu open"));
    check("done summary is verified only after grounded actions", result.status === "done" && result.verified && /compact view/i.test(result.summary));
    check("trace records actions and feedback per turn", result.turns[1].actions.length === 1 && result.turns[1].actions[0].ok && result.turns[0].actions[0].detail.includes("View menu"));
  }

  console.log("\n3. Rejected line stops the rest of the reply, then replans");
  {
    const req = beginRequest({ requestId: "req-loop-2", taskId: "req-loop-2", sessionId: "loop2", objective: "open the menu", ttlMs: 60000 });
    const frame = obs([{ id: 1, role: "button", name: "Menu", x: 10, y: 10, w: 60, h: 24 }], "Demo", false);
    const executed: string[] = [];
    let turn = 0;
    const replies = ['click 5000 5000\npress #1\ndone "opened"\n', 'press #1\ndone "opened"\n'];
    const result = await runIterativeLoop("open the menu", {
      taskId: "req-loop-2", sessionId: "loop2", planRevision: 1, requestId: "req-loop-2", signal: req.signal, maxTurns: 4,
      deps: {
        observe: async () => frame,
        stream: () => scripted([replies[turn++] ?? ""]),
        execute: async (line) => {
          executed.push(line.raw);
          return { ok: true, verified: true, detail: "invoked" };
        },
      },
    });
    check("lines after a rejected line in turn 1 do not run", result.turns[0].actions.length === 0 && result.turns[0].feedback.some((f) => f.includes("rejected")));
    check("turn 2 replans and runs correctly", executed.length === 1 && executed[0] === "press #1" && result.status === "done" && result.verified);
  }

  console.log("\n4. Failure feedback and cancellation");
  {
    const req = beginRequest({ requestId: "req-loop-3", taskId: "req-loop-3", sessionId: "loop3", objective: "click go", ttlMs: 60000 });
    const frame = obs([{ id: 1, role: "button", name: "Go", x: 10, y: 10, w: 60, h: 24 }], "Demo", false);
    const executed: string[] = [];
    let turn = 0;
    const replies = ['press #1\npress #1\n', 'press #1\ndone "done"\n'];
    const result = await runIterativeLoop("click go", {
      taskId: "req-loop-3", sessionId: "loop3", planRevision: 1, requestId: "req-loop-3", signal: req.signal, maxTurns: 3,
      deps: {
        observe: async () => frame,
        stream: () => scripted([replies[turn++] ?? ""]),
        execute: async (line) => {
          executed.push(line.raw);
          if (executed.length === 1) return { ok: false, verified: false, detail: "denied by safety gate" };
          return { ok: true, verified: true, detail: "clicked" };
        },
      },
    });
    check("a failed action stops later lines in that turn", executed.length === 2 && result.turns[0].actions.length === 1 && !result.turns[0].actions[0].ok);
    check("failure feedback leads to a new turn", result.turns.length === 2 && result.turns[1].actions[0].ok);
  }
  {
    const req = beginRequest({ requestId: "req-loop-4", taskId: "req-loop-4", sessionId: "loop4", objective: "draw", ttlMs: 60000 });
    const frame = obs([{ id: 1, role: "button", name: "Brush", x: 10, y: 10, w: 60, h: 24 }], "Paint", false);
    const executed: string[] = [];
    let turn = 0;
    const result = await runIterativeLoop("draw", {
      taskId: "req-loop-4", sessionId: "loop4", planRevision: 1, requestId: "req-loop-4", signal: req.signal, maxTurns: 3,
      deps: {
        observe: async () => frame,
        stream: () => scripted(['press #1\npress #1\ndone "done"\n']),
        execute: async (line) => {
          executed.push(line.raw);
          req.controller.abort("user stop");
          return { ok: true, verified: true, detail: "clicked" };
        },
      },
    });
    check("cancellation stops remaining lines and turns immediately", executed.length === 1 && result.status === "cancelled" && !result.verified && turn === 0);
  }
  {
    // An old request is superseded by a new prompt before the loop executes.
    const oldReq = beginRequest({ requestId: "req-loop-old", taskId: "req-loop-old", sessionId: "loop5", objective: "draw house", ttlMs: 60000 });
    beginRequest({ requestId: "req-loop-new", taskId: "req-loop-new", sessionId: "loop5", objective: "research", ttlMs: 60000 });
    let executions = 0;
    const result = await runIterativeLoop("draw house", {
      taskId: "req-loop-old", sessionId: "loop5", planRevision: 1, requestId: "req-loop-old", signal: oldReq.signal, maxTurns: 2,
      deps: {
        observe: async () => obs([], "Paint", false),
        stream: () => scripted(['click 100 100\n']),
        execute: async () => { executions++; return { ok: true, verified: true, detail: "click" }; },
      },
    });
    check("a superseded request never observes or executes", executions === 0 && result.status === "cancelled" && result.observations === 0);
  }

  console.log("\n5. Stuck guard and unverified completion");
  {
    const gate = beginRequest({ requestId: "req-loop-6", taskId: "req-loop-6", sessionId: "loop6", objective: "do it", ttlMs: 60000 });
    await sleep(1);
    const frame = obs([{ id: 1, role: "button", name: "Same", x: 10, y: 10, w: 60, h: 24 }], "Demo", false);
    let turn = 0;
    const result = await runIterativeLoop("do it", {
      taskId: "req-loop-6", sessionId: "loop6", planRevision: 1, requestId: "req-loop-6", signal: gate.signal, maxTurns: 6,
      deps: {
        observe: async () => frame,
        stream: () => scripted([turn++ === 0 ? 'note "thinking"\npress #1\n' : 'note "thinking"\npress #1\n']),
        execute: async () => ({ ok: true, verified: false, detail: "clicked without verified change" }),
      },
    });
    check("repeated reply without screen change stops as stuck", result.status === "stuck" && result.turns.length < 6, `status=${result.status} turns=${result.turns.length}`);
    check("unverified actions do not claim completion", !result.verified);
  }

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
