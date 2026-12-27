/**
 * Stream guard and incremental action dispatch tests.
 *
 * Cases adapted from Freefall's tests/test_stream_repeats.py
 * (MIT License, Copyright (c) 2026 Freefall contributors; upstream commit
 * 98c9b94ebe03bff926fb18f60092273ea39835f6).
 */

import { StreamGuard, type StreamChunk } from "../src/lib/synapse/streamGuard";
import {
  actionSignature,
  dispatchStreamedActions,
  isMutatingActionType,
} from "../src/lib/synapse/streamActions";
import { cancelTask, createTaskToken } from "../src/lib/synapse/cancellation";
import type { SynapseAction } from "../src/lib/synapse/contracts";
import type { ActionExecutionResult } from "../src/lib/synapse/orchestrator";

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

function through(chunks: StreamChunk[]): { text: string; guard: StreamGuard } {
  const guard = new StreamGuard();
  const text = chunks.map((c) => guard.feed(c)).join("");
  return { text, guard };
}

const PLAN = 'click 100 200\ntype "cats"\nclick 300 400\npress return\ndone "searched"\n';

function unreliableSplit(text: string, chunkSize: number): StreamDelta[] {
  const chunks: StreamDelta[] = [];
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    chunks.push({ text: text.slice(offset, offset + chunkSize), offset });
  }
  return chunks;
}

type StreamDelta = { text: string; offset: number; attempt?: number };

async function* chunksOf(items: StreamChunk[]): AsyncIterable<StreamChunk> {
  for (const item of items) yield item;
}

async function main() {
  console.log("\n1. StreamGuard: duplicates, order and restarts");
  {
    const chunk = "click 1 1\n";
    const { text, guard } = through([
      { text: chunk, offset: 0 },
      { text: chunk, offset: 0 },
    ]);
    check("same offset and text is delivered once", text === chunk && guard.repeats === 1 && guard.diverged === null);
  }
  {
    // Out of order: the later piece arrives first, then the earlier piece fills the gap.
    const a = "click 1 1\n";
    const b = "type x\n";
    const { text, guard } = through([
      { text: b, offset: a.length },
      { text: a, offset: 0 },
    ]);
    check("out-of-order chunks are delivered in order", text === a + b && guard.missing === 0 && guard.reordered === 1);
  }
  {
    const { text, guard } = through([
      { text: "click 1 1\n", offset: 0 },
      { text: "click 2 2\n", offset: 0 },
    ]);
    check(
      "the same offset with other text is not trusted",
      text === "click 1 1\n" && guard.diverged !== null && guard.diverged.includes("different text")
    );
  }
  {
    const first: StreamChunk[] = [
      { text: "click 100 200\n", offset: 0 },
      { text: "type ", offset: 14 },
    ];
    const again: StreamChunk[] = [
      { text: "click 100 200\ntype ", offset: 0, attempt: 1 },
      { text: '"cats"\n', offset: 19, attempt: 1 },
    ];
    const { text, guard } = through([...first, ...again]);
    check(
      "a reply started over runs only what is new",
      text === 'click 100 200\ntype "cats"\n' && guard.restarts === 1 && guard.diverged === null,
      JSON.stringify(text)
    );
  }
  {
    const { text, guard } = through([
      { text: "click 100 200\n", offset: 0 },
      { text: "type ", offset: 14 },
      { text: "click 999 999\n", offset: 0, attempt: 1 },
    ]);
    check(
      "a restart with other lines is not trusted",
      text === "click 100 200\ntype " && guard.diverged !== null && guard.diverged.includes("different lines")
    );
  }
  {
    const { text, guard } = through([
      { text: "click 1 1\n", offset: 0, attempt: 1 },
      { text: "click 1 1\n", offset: 0, attempt: 0 },
    ]);
    check("late chunks from a replaced attempt are dropped", text === "click 1 1\n" && guard.repeats === 1);
  }
  {
    const { text, guard } = through([
      { text: "click 1 1\n", offset: 0 },
      { text: "click 3 3\n", offset: 20 },
    ]);
    check("a gap that never fills holds back what follows", text === "click 1 1\n" && guard.missing === 1);
  }
  {
    const scroll = "scroll 1 1 0 300\n";
    const { text, guard } = through([scroll, scroll]);
    check(
      "plain text passes through including intended repeats",
      text === scroll + scroll && guard.diverged === null
    );
  }
  {
    const guard = new StreamGuard();
    for (let i = 0; i < 300; i++) guard.feed({ text: "x", offset: 10 + i });
    check("pending chunks are bounded", guard.diverged === "too many chunks out of order");
  }
  {
    const { text, guard } = through(unreliableSplit(PLAN, 4));
    check(
      "chunked delivery of the full plan matches once, in order",
      text === PLAN && guard.missing === 0 && guard.diverged === null,
      JSON.stringify(text)
    );
  }

  console.log("\n2. Incremental dispatch: dedupe, stop-on-failure, cancellation");
  const defaults = { taskId: "t_stream_test", sessionId: "s_stream_test", planRevision: 1 };
  const results = (ok: boolean): ActionExecutionResult => ({
    ok,
    actionId: "a",
    verified: ok,
    detail: ok ? "ok" : "denied",
    durationMs: 1,
  });
  {
    createTaskToken(defaults.taskId, defaults.sessionId, defaults.planRevision);
    const ran: SynapseAction[] = [];
    const click = '{"action_id":"same_delivery","action_type":"click_element","target":"OK","arguments":{}}\n';
    const out = await dispatchStreamedActions(
      chunksOf([click, click]),
      defaults,
      {
        execute: async (a) => {
          ran.push(a);
          return results(true);
        },
      }
    );
    check("the same explicit action_id delivered twice runs once", ran.length === 1 && out.length === 1, `ran=${ran.length}`);
  }
  {
    defaults.taskId = "t_stream_intentional";
    createTaskToken(defaults.taskId, defaults.sessionId, defaults.planRevision);
    const ran: SynapseAction[] = [];
    const click = '{"action_type":"click_element","target":"OK","arguments":{}}\n';
    const out = await dispatchStreamedActions(chunksOf([click, click]), defaults, {
      execute: async (a) => {
        ran.push(a);
        return results(true);
      },
    });
    check("two identical actions with distinct identities both run (intentional repeat)", ran.length === 2 && out.length === 2, `ran=${ran.length}`);
  }
  {
    defaults.taskId = "t_stream_ids";
    createTaskToken(defaults.taskId, defaults.sessionId, defaults.planRevision);
    const ran: SynapseAction[] = [];
    const stream =
      '{"action_id":"stroke_1","action_type":"drag","target":"canvas","arguments":{"x1":1,"y1":1,"x2":9,"y2":9}}\n' +
      '{"action_id":"stroke_2","action_type":"drag","target":"canvas","arguments":{"x1":1,"y1":1,"x2":9,"y2":9}}\n';
    await dispatchStreamedActions(chunksOf([stream]), defaults, {
      execute: async (a) => {
        ran.push(a);
        return results(true);
      },
    });
    check("two drawing strokes with different action ids both run", ran.length === 2, `ran=${ran.length}`);
  }
  {
    defaults.taskId = "t_stream_fail";
    createTaskToken(defaults.taskId, defaults.sessionId, defaults.planRevision);
    const ran: SynapseAction[] = [];
    const stream =
      '{"action_type":"click_element","target":"OK","arguments":{}}\n' +
      '{"action_type":"type_text","target":"Box","arguments":{"text":"never"}}\n';
    const out = await dispatchStreamedActions(chunksOf([stream]), defaults, {
      execute: async (a) => {
        ran.push(a);
        return results(a.action_type === "click_element" ? false : true);
      },
    });
    check(
      "a failed action stops the rest of the reply",
      ran.length === 1 && ran[0].action_type === "click_element" && out.length === 1 && !out[0].ok,
      `ran=${ran.map((a) => a.action_type).join(",")}`
    );
  }
  {
    defaults.taskId = "t_stream_cancel";
    createTaskToken(defaults.taskId, defaults.sessionId, defaults.planRevision);
    const ran: SynapseAction[] = [];
    const stream =
      '{"action_type":"click_element","target":"A","arguments":{}}\n' +
      '{"action_type":"click_element","target":"B","arguments":{}}\n';
    await dispatchStreamedActions(chunksOf([stream]), defaults, {
      execute: async (a) => {
        ran.push(a);
        cancelTask(defaults.taskId, "user stop");
        return results(true);
      },
    });
    check("cancellation prevents queued actions from running", ran.length === 1, `ran=${ran.length}`);
  }
  {
    defaults.taskId = "t_stream_guard";
    createTaskToken(defaults.taskId, defaults.sessionId, defaults.planRevision);
    const ran: SynapseAction[] = [];
    const first = '{"action_type":"click_element","target":"A","arguments":{}}';
    const other = '{"action_type":"click_element","target":"B","arguments":{}}';
    await dispatchStreamedActions(
      chunksOf([
        { text: first, offset: 0 },
        { text: other, offset: 0 },
      ]),
      defaults,
      {
        execute: async (a) => {
          ran.push(a);
          return results(true);
        },
      }
    );
    check("a diverging reply stops after the actions already run", ran.length === 1 && ran[0].target === "A");
  }
  {
    const mutating = isMutatingActionType("click_element") && isMutatingActionType("file_write");
    const nonMutating = !isMutatingActionType("find_element") && !isMutatingActionType("read_screen");
    const a = actionSignature({ action_type: "type_text", target: "Box", arguments: { b: 1, a: 2 } });
    const b = actionSignature({ action_type: "type_text", target: "Box", arguments: { a: 2, b: 1 } });
    check("mutation classification and stable action signature", mutating && nonMutating && a === b);
  }

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
