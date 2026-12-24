import assert from "node:assert/strict";
import { interpretGoal, validateGoalSpec, planGoalAction, labelScore, type GoalCandidate, type GoalSpec } from "../src/lib/synapse/goal";

const apps: Record<string, string> = { settings: "settings", clock: "clock", paint: "paint", calculator: "calculator", edge: "edge" };
const appName = (s: string) => apps[s.trim().toLowerCase()];
const el = (name: string, type: string, extra: Partial<GoalCandidate> = {}): GoalCandidate => ({ name, type, enabled: true, x: 0, y: 0, w: 80, h: 24, ...extra });

// Goal grammar: verb/role based, context carry, and blocked outcomes.
let g = interpretGoal("Turn on Dark preview in Edge", { appName });
assert.deepEqual(g, { app: "edge", mode: "set_state", target: "Dark preview", desired: true });
g = interpretGoal("Enable the Magnifier in Paint", { appName });
assert.equal(g?.mode, "set_state"); assert.equal(g?.desired, true);
g = interpretGoal("Turn the Fill tool off in Paint", { appName });
assert.equal(g?.desired, false); assert.equal(g?.target.replace(/\s+/g, " "), "Fill tool");
g = interpretGoal("Search Settings for keyboard", { appName });
assert.deepEqual(g, { app: "settings", mode: "search", target: "search", text: "keyboard" });
g = interpretGoal("Search for alpha in Edge", { appName });
assert.equal(g?.text, "alpha");
g = interpretGoal("Show the Stopwatch in Clock", { appName });
assert.equal(g?.mode, "navigate"); assert.equal(g?.target, "Stopwatch");
g = interpretGoal("Change Calculator to Scientific mode", { appName });
assert.equal(g?.app, "calculator"); assert.equal(g?.mode, "navigate");
g = interpretGoal("Go to the Privacy and security page in Settings", { appName });
assert.equal(g?.target, "Privacy and security");
g = interpretGoal("Show the stopwatch", { appName, appContext: "clock" });
assert.equal(g?.app, "clock");
assert.equal(interpretGoal("Delete notifications in Settings", { appName }), null);
assert.equal(interpretGoal("Turn off firewall in Settings", { appName }), null);
assert.equal(interpretGoal("Send the form to Settings", { appName }), null);

// Validation rejects unsafe or mismatched search goals at the router boundary.
const search = interpretGoal("Search Settings for keyboard", { appName })!;
assert.equal(validateGoalSpec("Search Settings for keyboard", search), true);
assert.equal(validateGoalSpec("Search Settings for mouse", search), false);
assert.equal(validateGoalSpec("Search Settings for api key", { ...search, text: "api key" }), false);
assert.equal(validateGoalSpec("Turn off firewall in Settings", { app: "settings", mode: "set_state", target: "firewall", desired: false }), false);

// Semantic ranking handles synonyms/stems and ignores unsafe names.
assert.ok(labelScore("Colour picker", "Color picker") > 1);
assert.ok(labelScore("Apps", "Apps") > labelScore("Apps", "Accounts"));

// Planner: toggle set, already desired, navigation select, menu expand, search typing.
let action = planGoalAction({ process: "paint", hwnd: 1, elements: [el("Fill", "Button", { toggle: "Off" })] }, { app: "paint", mode: "set_state", target: "Fill", desired: true }, new Set());
assert.equal(action.action, "set");
action = planGoalAction({ process: "paint", hwnd: 1, elements: [el("Fill", "Button", { toggle: "On" })] }, { app: "paint", mode: "set_state", target: "Fill", desired: true }, new Set());
assert.equal(action.action, "done");
action = planGoalAction({ process: "settings", hwnd: 1, elements: [el("Personalization", "ListItem", { selected: false })] }, { app: "settings", mode: "navigate", target: "Personalization" }, new Set());
assert.equal(action.action, "select");
action = planGoalAction({ process: "settings", hwnd: 1, elements: [el("Personalization", "ListItem", { selected: true })] }, { app: "settings", mode: "navigate", target: "Personalization" }, new Set());
assert.equal(action.action, "done");
action = planGoalAction({ process: "paint", hwnd: 1, elements: [el("View", "MenuItem", { expand: "Collapsed" })] }, { app: "paint", mode: "navigate", target: "View" }, new Set());
assert.equal(action.action, "expand");

// Search ignores browser address bars; visited candidates are replanned.
const addr = el("Address and search bar", "Edit", { value: "file:///x" });
const field = el("Search docs", "Edit", { value: "" });
action = planGoalAction({ process: "msedge", hwnd: 1, elements: [addr, field] }, { app: "edge", mode: "search", target: "search", text: "alpha" }, new Set());
assert.equal(action.action, "type"); assert.equal(action.item.name, "Search docs");
action = planGoalAction({ process: "msedge", hwnd: 1, elements: [addr, field] }, { app: "edge", mode: "search", target: "search", text: "alpha" }, new Set(["Edit:search docs"]));
assert.equal(action.action, "explore");

// Ambiguous same-score controls fail safely instead of clicking one.
action = planGoalAction({ process: "x", hwnd: 1, elements: [el("Alpha", "Button", { toggle: "Off" }), el("Beta", "Button", { toggle: "Off" })] }, { app: "x", mode: "set_state", target: "Alpha Beta", desired: true }, new Set());
assert.equal(action.action, "fail");

// Visited state removes a failed candidate and allows a replan.
const candidates = [el("Dark preview", "Button", { toggle: "Off" })];
const spec: GoalSpec = { app: "edge", mode: "set_state", target: "Dark preview", desired: true };
assert.equal(planGoalAction({ process: "msedge", hwnd: 1, elements: candidates }, spec, new Set()).action, "set");
assert.notEqual(planGoalAction({ process: "msedge", hwnd: 1, elements: candidates }, spec, new Set(["Button:dark preview"])).action, "set");

// Semantic matching stays conservative: suffixes do not merge unrelated nouns,
// and an exact label outranks a longer unrelated phrase containing the word.
assert.equal(labelScore("time", "timer"), 0);
assert.ok(labelScore("alarm", "Alarm") > labelScore("alarm", "Edit alarms"));
// Composable primitives: input, read and invoke share the same planner.
const apps2: Record<string, string> = { ...apps, word: "word", code: "code", "visual studio code": "code" };
const appName2 = (s: string) => apps2[s.trim().toLowerCase()];
const inputGoal = interpretGoal('Type "hello world" into the document in Word', { appName: appName2 });
assert.deepEqual(inputGoal, { app: "word", mode: "input", target: "document", text: "hello world" });
assert.equal(validateGoalSpec('Type "hello world" into the document in Word', inputGoal!), true);
assert.equal(validateGoalSpec('Type "other" into the document in Word', inputGoal!), false);
assert.equal(interpretGoal("Type my password into the document in Word", { appName: appName2 }), null);
const readGoal = interpretGoal("Read the document in Word", { appName: appName2 });
assert.deepEqual(readGoal, { app: "word", mode: "read", target: "document" });
const invokeGoal = interpretGoal("Invoke the Extensions view in Visual Studio Code", { appName: appName2 });
assert.equal(invokeGoal?.mode, "invoke");
assert.equal(invokeGoal?.target, "Extensions view");
const inputField = el("Document", "Edit", { value: "" });
action = planGoalAction({ process: "winword", hwnd: 1, elements: [inputField] }, inputGoal!, new Set());
assert.equal(action.action, "type");
assert.equal((action as any).text, "hello world");
const doc = el("Document content", "Document");
action = planGoalAction({ process: "winword", hwnd: 1, elements: [doc] }, readGoal!, new Set());
assert.equal(action.action, "read");
action = planGoalAction({ process: "code", hwnd: 1, elements: [el("Extensions", "Button")] }, invokeGoal!, new Set());
assert.equal(action.action, "click");
// Contrastive semantics preserve direction/action distinctions.
assert.equal(labelScore("Sign in", "Sign up"), 0);
assert.ok(labelScore("Sign in", "Sign in") > 1.4);
assert.equal(labelScore("Notifications on", "Notifications off"), 0);
assert.equal(labelScore("Move up", "Move down"), 0);
assert.equal(labelScore("Start service", "Stop service"), 0);
assert.equal(labelScore("Enable sync", "Disable sync"), 0);
const putGoal = interpretGoal("Switch Excel to the New page", { appName: (s) => s.toLowerCase() === "excel" ? "excel" : undefined });
assert.equal(putGoal?.mode, "navigate"); assert.equal(putGoal?.target, "New");
const signInGoal = interpretGoal("Navigate to the Sign in page in Edge", { appName: (s) => apps[s.trim().toLowerCase()] });
assert.equal(signInGoal?.mode, "navigate"); assert.equal(signInGoal?.target, "Sign in");
const featuredGoal = interpretGoal("Navigate to the Featured content page in Edge", { appName: (s) => apps[s.trim().toLowerCase()] });
assert.equal(featuredGoal?.target, "Featured content");

// Capability registry carries executable contracts and one generated schema.
import { CAPABILITIES, getCapability, capabilityCatalog, capabilityActions, goalModes } from "../src/lib/synapse/capabilities";
import { contextSchema, bindActions } from "../src/lib/synapse/contextPlan";
assert.ok(CAPABILITIES.length >= 15);
for (const c of CAPABILITIES) {
  assert.ok(c.purpose && c.verification && c.cancellation && c.permissions && c.executor && c.postcondition);
  assert.ok(c.tool && capabilityActions().includes(c.tool.split("/")[0]), "advertised capability has an implementation: " + c.name);
  assert.ok(Object.keys(c.inputSchema).length > 0);
}
assert.equal(getCapability("read")?.permissions, "read-only");
assert.equal(getCapability("execute_program")?.tool, "code_repair");
assert.ok(capabilityCatalog().includes("search:"));
for (const mode of ["set_state", "navigate", "search", "input", "read", "invoke"]) assert.ok(goalModes().includes(mode));
assert.ok(contextSchema.includes("input") && contextSchema.includes("read") && contextSchema.includes("invoke"));
const readStep = bindActions([{ op: "solveUiGoal", app: "Word", mode: "read", target: "document" }], "Read the document in Word", "none");
assert.equal(readStep[0]?.tool, "ui_goal"); assert.equal(JSON.parse(readStep[0].input).mode, "read");
const inputStep = bindActions([{ op: "solveUiGoal", app: "Word", mode: "input", target: "document", text: "hello" }], "Type hello into the document in Word", "none");
assert.equal(inputStep[0]?.tool, "ui_goal"); assert.equal(JSON.parse(inputStep[0].input).text, "hello");
console.log("synapseGoal tests passed");
