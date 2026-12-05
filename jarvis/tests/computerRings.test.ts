// Numbered teaching rings — tests, with a real walkthrough session.
//
// Run with: npx tsx tests/computerRings.test.ts
//
// The parser half is pure. The session half is real: it registers actual screen
// rectangles, re-rings one of them through the same PowerShell overlay the app
// uses, and checks the reply names the right control.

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
  const {
    parseRingCommand,
    ringLabel,
    startWalkthrough,
    currentWalkthrough,
    handleRingCommand,
    clearWalkthrough,
    signalMoved,
  } = await import("../src/lib/computer/rings");

  console.log("\n1. Follow-ups parse, ordinary sentences do not");
  const cases: Array<[string, boolean, string]> = [
    ["click 2", true, "ring"],
    ["Click 2.", true, "ring"],
    ["show step 3", true, "ring"],
    ["ring number 2", true, "ring"],
    ["click two", true, "ring"],
    ["#2", true, "ring"],
    ["next", true, "next"],
    ["next step", true, "next"],
    ["show all", true, "all"],
    ["where are we", true, "status"],
    ["click the search box", false, ""],
    ["click the 2nd result in google", false, ""],
    ["2", false, ""],
    ["what is the weather", false, ""],
    ["explain this error to me", false, ""],
  ];
  for (const [text, shouldParse, kind] of cases) {
    const cmd = parseRingCommand(text);
    const ok = shouldParse ? cmd?.kind === kind : cmd === null;
    check(`"${text}" → ${shouldParse ? kind : "not a ring command"}`, ok, JSON.stringify(cmd));
  }

  const cmd2 = parseRingCommand("click 2");
  check("click 2 is 0-based index 1", cmd2?.kind === "ring" && cmd2.index === 1, JSON.stringify(cmd2));

  console.log("\n2. Ring labels are numbered");
  check("ring 2 of 3 · Search", ringLabel(1, 3, "Search") === "2 of 3 · Search", ringLabel(1, 3, "Search"));

  console.log("\n3. Without a walkthrough, it says so instead of guessing");
  clearWalkthrough();
  const orphan = await handleRingCommand("click 2");
  check("answers honestly", Boolean(orphan?.reply.includes("not pointing at anything")), orphan?.reply);
  check("plain chat is not consumed", (await handleRingCommand("write me a poem")) === null);
  check("no session is remembered", currentWalkthrough() === null);

  console.log("\n3b. Auto-advance: a foreground change is immediate, a tree change needs two polls");
  const base = { foreground: "chrome::YouTube", controls: "Button:Home|Link:Shorts", count: 2 };
  const changedTree = { ...base, controls: "Button:Home|Link:Shorts|Link:History", count: 3 };
  check("no change → no advance", !signalMoved(base, base, null).advance);
  const nav = signalMoved({ ...base, foreground: "chrome::Shorts" }, base, null);
  check("a new foreground window advances immediately", nav.advance && nav.reason === "foreground");
  check(
    "no published controls is not evidence (Chrome drops its tree when idle)",
    !signalMoved({ ...base, controls: "", count: 0 }, base, null).advance
  );
  const one = signalMoved(changedTree, base, null);
  check("one different control reading is not enough", !one.advance);
  check("but it is remembered", one.pending !== null);
  const two = signalMoved(changedTree, base, one.pending);
  check("the same reading twice → advance", two.advance && two.reason === "controls");
  check("advance clears the pending reading", two.pending === null);
  check("a reading that returns to baseline resets", signalMoved(base, base, one.pending).pending === null);

  console.log("\n4. A real session: the right control is re-ringed");
  const points = [
    { rect: { x: 300, y: 300, w: 160, h: 34 }, label: "Search", instruction: "Click the search box." },
    { rect: { x: 520, y: 300, w: 140, h: 34 }, label: "Sign In", instruction: "Click Sign In." },
    { rect: { x: 700, y: 300, w: 120, h: 34 }, label: "Menu", instruction: "Open the menu." },
  ];
  // auto:false — this half of the test drives the rings by hand; the live
  // auto-advance is proven screen-by-screen in computerRingsLive.test.ts.
  startWalkthrough({ goal: "teach me how to search", points, holdMs: 250, auto: false });
  const session = currentWalkthrough();
  check("session remembers all three rings", session?.total === 3, JSON.stringify(session));

  // Ring 2 is the second point, not the second-by-search: "Sign In" sits at
  // index 1, which is exactly what a user reading the rings means by "2".
  const second = await handleRingCommand("click 2");
  check("reply names ring 2 of 3", Boolean(second?.reply.includes("2 of 3")), second?.reply);
  check("reply names the real control", Boolean(second?.reply.includes("Sign In")), second?.reply);
  check("reply repeats the step", Boolean(second?.reply.includes("Click Sign In")), second?.reply);
  check("cursor moved to ring 2", currentWalkthrough()?.cursor === 1, String(currentWalkthrough()?.cursor));

  const next = await handleRingCommand("next");
  check("next moves to ring 3", Boolean(next?.reply.includes("3 of 3") && next?.reply.includes("Menu")), next?.reply);
  check("cursor moved to ring 3", currentWalkthrough()?.cursor === 2, String(currentWalkthrough()?.cursor));

  const beyond = await handleRingCommand("next");
  check("heights are bounded at the last ring", Boolean(beyond?.reply.includes("3 of 3") && beyond?.reply.includes("last one")), beyond?.reply);
  check("cursor stays on the last ring", currentWalkthrough()?.cursor === 2);

  const missing = await handleRingCommand("click 9");
  check("out-of-range ring is refused, with the list", Boolean(missing?.reply.includes("only 3 rings") && missing?.reply.includes("Sign In")), missing?.reply);

  const status = await handleRingCommand("which step");
  check("status reports the current ring", Boolean(status?.reply.includes("3 of 3")), status?.reply);

  const all = await handleRingCommand("show all");
  check("show all restarts the sequence", Boolean(all?.reply.includes("Ringing all 3")), all?.reply);
  check("restart keeps every ring", currentWalkthrough()?.total === 3);

  clearWalkthrough();
  check("clear releases the session", currentWalkthrough() === null);

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
