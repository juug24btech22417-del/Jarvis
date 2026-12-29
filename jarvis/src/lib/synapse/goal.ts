// Generic goal interpretation and semantic control grounding.
//
// This module contains no application-specific workflows. It turns a
// goal-level clause ("make notifications off in Settings", "show the
// stopwatch in Clock") into a small goal descriptor using general verb and
// role grammar, then ranks whatever controls the live interface exposes by
// meaning (token/stem/synonym overlap + control role/state), not by a stored
// per-app control list.

export type GoalMode = "set_state" | "navigate" | "search" | "input" | "read" | "invoke";
export interface GoalSpec {
  app: string;
  mode: GoalMode;
  target: string;
  desired?: boolean;
  text?: string;
}

export interface GoalCandidate {
  name: string;
  type: string;
  enabled: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  toggle?: string;
  selected?: boolean;
  expand?: string;
  value?: string;
  ocr?: boolean;
}

export interface GoalView {
  process: string;
  hwnd: number;
  elements: GoalCandidate[];
}

export type GoalAction =
  | { action: "done"; message: string; control?: string }
  | { action: "set"; item: GoalCandidate; desired: boolean; key: string }
  | { action: "select"; item: GoalCandidate; key: string }
  | { action: "expand"; item: GoalCandidate; key: string }
  | { action: "click"; item: GoalCandidate; key: string }
  | { action: "type"; item: GoalCandidate; text: string; key: string }
  | { action: "read"; item?: GoalCandidate; key: string }
  | { action: "explore"; key: string }
  | { action: "scroll"; key: string }
  | { action: "ocr"; key: string }
  | { action: "fail"; message: string };

// Keep direction, negation and action/state particles (in, on, off, up, down,
// left, right, not, no, never, start, end). Removing them made "Sign in" and
// "Sign up" look identical. Only filler words and generic UI nouns are dropped.
const STOP = new Set([
  "the", "a", "an", "to", "into", "of", "and", "then", "please", "jarvis",
  "my", "this", "that", "it", "for", "with", "me", "can", "you", "could", "would",
  "from", "at", "by", "all", "what", "which", "is", "make", "sure",
  "want", "need", "should", "i", "turn", "switch", "set", "enable", "disable",
  "activate", "deactivate", "show", "open", "display", "go", "navigate", "bring",
  "reveal", "search", "look", "find", "type", "enter", "write", "put", "change",
  "mode", "page", "tab", "section", "panel", "screen", "view", "menu", "button",
  "item", "option", "control", "toggle", "setting", "tool", "window", "app",
]);

// Contrastive particles must match, not merely add noise. Opposite directions
// or negation cannot satisfy each other through stemming/synonyms.
const OPPOSITES: Record<string, string[]> = {
  in: ["out", "up"], out: ["in"], up: ["down", "in"], down: ["up"],
  on: ["off"], off: ["on"], left: ["right"], right: ["left"],
  start: ["stop", "end"], stop: ["start", "continue"], end: ["start"],
  enable: ["disable"], disable: ["enable"], allow: ["deny", "block"], deny: ["allow"],
  yes: ["no"], no: ["yes"], not: ["is"], never: ["always"], before: ["after"], after: ["before"],
};

// General language synonyms across desktop interfaces, not app workflows.
const SYNONYMS: Record<string, string[]> = {
  color: ["colour"],
  colour: ["color"],
  sound: ["audio", "volume"],
  audio: ["sound"],
  volume: ["sound", "audio"],
  screen: ["display", "monitor"],
  display: ["screen"],
  notification: ["notifications", "alerts", "alert"],
  notifications: ["notification", "alerts", "alert"],
  alerts: ["notifications", "notification"],
  app: ["apps", "application", "applications"],
  apps: ["app", "application", "applications"],
  applications: ["apps", "app"],
  storage: ["disk", "space"],
  disk: ["storage"],
  privacy: ["permissions", "security"],
  network: ["internet", "wifi"],
  wifi: ["network", "wireless"],
  mouse: ["pointer"],
  pointer: ["mouse"],
  keyboard: ["keys"],
  timer: ["timers", "countdown"],
  stopwatch: ["stopwatches"],
  alarm: ["alarms"],
  personalization: ["personalisation", "background", "theme"],
  background: ["personalization", "wallpaper"],
  update: ["updates"],
  sleep: ["hibernate"],
  power: ["battery"],
};

export function normalizeGoalText(s: string): string {
  return String(s || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function goalTokens(s: string): string[] {
  return normalizeGoalText(s).split(" ").filter(Boolean);
}

function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  if (i < a.length || j < b.length) edits++;
  return edits <= 1;
}

/** Same word up to plural/stem/typo or a general language synonym. */
export function tokensRelated(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 3 && b.length >= 3) {
    if (a.replace(/s$/, "") === b.replace(/s$/, "")) return true;
    if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) {
      const longer = a.length > b.length ? a : b
      const shorter = a.length > b.length ? b : a
      // Allow only common inflections, not unrelated short words (time/timer).
      if (/^(?:s|es|ing|ed|er|ers|ion|ions)$/.test(longer.slice(shorter.length))) return true
    }
    if (a.length >= 5 && b.length >= 5 && Math.abs(a.length - b.length) <= 2 && withinOneEdit(a, b)) return true;
    const stem = Math.min(a.length, b.length, 6);
    if (stem >= 5 && a.slice(0, stem) === b.slice(0, stem)) return true;
  }
  return (SYNONYMS[a] || []).some((s) => s === b || s.replace(/s$/, "") === b.replace(/s$/, ""));
}

/** Content tokens used to compare a requested target with a control label. */
export function targetTokens(target: string): string[] {
  const all = goalTokens(target);
  const core = all.filter((t) => t.length >= 2 && !STOP.has(t));
  return core.length ? core : all.filter((t) => t.length >= 2);
}

function contentTokens(s: string): string[] {
  return goalTokens(s).filter((t) => t.length >= 2);
}

/** Semantic similarity 0..1 between a requested target and a control label. */
export function labelScore(target: string, label: string): number {
  const want = targetTokens(target);
  const have = contentTokens(label);
  if (!want.length || !have.length) return 0;
  // A directly opposing direction/state token is a different target. Check
  // raw request words too, because generic action verbs are dropped from
  // targetTokens but still distinguish "enable sync" from "disable sync".
  const rawWant = goalTokens(target);
  const opposed = rawWant.some((w) => (OPPOSITES[w] || []).some((o) => have.includes(o)));
  if (opposed) return 0;
  let hit = 0;
  for (const w of want) {
    if (have.some((h) => tokensRelated(h, w))) hit++;
  }
  if (!hit) return 0;
  let score = hit / want.length;
  // Exact content-token sequence is stronger than bag-of-words overlap.
  if (want.join(" ") === have.join(" ")) score += 0.3;
  // Extra unmatched contrastive tokens are a different action, not noise.
  const contrastive = new Set(["in", "out", "up", "down", "on", "off", "left", "right", "not", "no", "never", "start", "stop", "end", "before", "after"]);
  if (have.some((h) => contrastive.has(h) && !want.some((w) => tokensRelated(h, w)))) score -= 0.4;
  if (hit === want.length) score += 0.25;
  const phraseWanted = normalizeGoalText(target.replace(/\b(?:the|a|an)\b/g, "")).trim();
  const phraseHave = normalizeGoalText(label);
  if (phraseWanted && (phraseHave === phraseWanted || phraseHave.split(" ").every((t) => want.some((w) => tokensRelated(t, w))))) {
    score += 0.4;
  }
  const extra = have.filter((h) => !want.some((w) => tokensRelated(h, w))).length;
  score -= Math.min(0.18, extra * 0.035);
  return Math.max(0, Math.min(1.6, score));
}

const RISKY_CLICK = /\b(?:send|submit|purchase|buy|pay|delete|remove|erase|destroy|uninstall|install|format|publish|post|transfer|confirm|order|checkout|close|quit|exit|shutdown|shut down|restart|sign out|log out|save|print|reset|update|upgrade|allow|deny|grant|execute|turn off firewall|disable firewall|clear|discard|remove all|erase all|sign in|log in)\b/i;
const SENSITIVE = /\b(?:password|passcode|secret|token|credential|api[_ -]?key)\b/i;
const NAV_TYPES = new Set(["ListItem", "TabItem", "MenuItem", "TreeItem", "Hyperlink"]);
const ALLOWED_TYPES = new Set([
  "Button", "SplitButton", "CheckBox", "RadioButton", "ListItem", "TabItem", "MenuItem", "TreeItem", "Hyperlink", "Edit",
]);

function usable(c: GoalCandidate): boolean {
  return c.enabled && c.w > 0 && c.h > 0 && typeof c.name === "string" && c.name.trim().length >= 1 && c.name.length <= 80 &&
    !SENSITIVE.test(c.name) && !RISKY_CLICK.test(c.name);
}

function itemKey(c: GoalCandidate): string {
  return c.type + ":" + c.name.trim().toLowerCase();
}

interface Scored {
  item: GoalCandidate;
  score: number;
}

function rank(items: GoalCandidate[], target: string, filter: (c: GoalCandidate) => boolean, visited: Set<string>): Scored[] {
  return items
    .filter((c) => usable(c) && filter(c) && !visited.has(itemKey(c)))
    .map((item) => ({ item, score: labelScore(target, item.name) }))
    .filter((s) => s.score >= 0.8)
    .sort((a, b) => b.score - a.score || a.item.name.length - b.item.name.length);
}

function topUnique(ranked: Scored[], allowSameName = true): { top?: GoalCandidate; error?: string } {
  if (!ranked.length) return {};
  const top = ranked[0];
  const second = ranked[1];
  if (second && top.score - second.score < 0.05) {
    if (allowSameName && normalizeGoalText(top.item.name) === normalizeGoalText(second.item.name)) {
      // Duplicate accessible labels at the same score cannot be told apart safely.
      return { error: `Several controls named ${top.item.name} match. Name one exact control.` };
    }
    return { error: `Several controls match in ${top.item.name} / ${second.item.name}. Name one exact control.` };
  }
  return { top: top.item };
}

function alreadyDesired(c: GoalCandidate, desired: boolean): boolean {
  if (typeof c.toggle !== "string") return false;
  return desired ? c.toggle === "On" : c.toggle === "Off";
}

/**
 * Choose the next grounded step toward a goal from the current UI tree.
 * Pure and deterministic so replanning and ambiguity handling are testable.
 */
export function planGoalAction(view: GoalView, goal: GoalSpec, visited: Set<string>): GoalAction {
  const items = view.elements || [];
  const proc = view.process || "the app";
  if (goal.mode === "set_state") {
    const desired = goal.desired !== false;
    const toggles = rank(items, goal.target, (c) => typeof c.toggle === "string" && (c.type === "Button" || c.type === "CheckBox"), visited);
    if (toggles.length) {
      const pick = topUnique(toggles);
      if (pick.error) return { action: "fail", message: pick.error };
      const item = pick.top!;
      if (alreadyDesired(item, desired)) {
        return {
          action: "done",
          control: item.name,
          message: `${item.name} is already ${desired ? "on" : "off"} in ${proc}.`,
        };
      }
      return { action: "set", item, desired, key: itemKey(item) };
    }
    // Drill into a matching page/list entry, but never invoke an arbitrary
    // action button to flip a setting.
    // Skip an already selected page entry: we are on that page and still need
    // to find the actual state control inside it.
    const nav = rank(items, goal.target, (c) => NAV_TYPES.has(c.type) && c.type !== "Hyperlink" && c.selected !== true, visited);
    if (nav.length) {
      const pick = topUnique(nav);
      if (pick.error) return { action: "fail", message: pick.error };
      const item = pick.top!;
      if (item.type === "MenuItem") return { action: "expand", item, key: itemKey(item) };
      return { action: "select", item, key: itemKey(item) };
    }
    const buttons = rank(items, goal.target, (c) => c.type === "Button" && typeof c.toggle !== "string", visited);
    if (buttons.length) {
      const pick = topUnique(buttons);
      if (pick.error) return { action: "fail", message: pick.error };
      return { action: "click", item: pick.top!, key: itemKey(pick.top!) };
    }
  }
  if (goal.mode === "navigate") {
    const nav = rank(items, goal.target, (c) => NAV_TYPES.has(c.type), visited);
    if (nav.length) {
      const pick = topUnique(nav);
      if (pick.error) return { action: "fail", message: pick.error };
      const item = pick.top!;
      if (item.type === "MenuItem") return { action: "expand", item, key: itemKey(item) };
      if (item.selected === true) {
        return { action: "done", control: item.name, message: `${item.name} is already selected in ${proc}.` };
      }
      return { action: "select", item, key: itemKey(item) };
    }
    const buttons = rank(items, goal.target, (c) => c.type === "Button" || c.type === "SplitButton", visited);
    if (buttons.length) {
      const pick = topUnique(buttons);
      if (pick.error) return { action: "fail", message: pick.error };
      return { action: "click", item: pick.top!, key: itemKey(pick.top!) };
    }
    // OCR text labels are clickable when the app exposes no accessible
    // controls (custom-drawn tabs, MMC trees, XAML islands).
    const labels = rank(items, goal.target, (c) => c.type === "Text", visited);
    if (labels.length) {
      const pick = topUnique(labels);
      if (pick.error) return { action: "fail", message: pick.error };
      return { action: "click", item: pick.top!, key: itemKey(pick.top!) };
    }
  }
  if (goal.mode === "input") {
    const generic = /^(?:document|page|window|editor|note|field|text|textbox|input|body|content)$/i.test(goal.target || "");
    const isAddressBar = (c: GoalCandidate) => /\baddress(?:\s+and\s+search)?\s+bar\b|search or enter (?:web )?address/i.test(c.name);
    let edits = rank(items, goal.target, (c) => c.type === "Edit" && !isAddressBar(c), visited);
    if (!edits.length && generic) {
      edits = items.filter((c) => usable(c) && c.type === "Edit" && !isAddressBar(c) && !visited.has(itemKey(c)))
        .map((item) => ({ item, score: 1 }));
    }
    if (edits.length) {
      const pick = topUnique(edits);
      if (pick.error) return { action: "fail", message: pick.error };
      const item = pick.top!;
      if (typeof item.value === "string" && item.value === goal.text) {
        return { action: "done", control: item.name, message: `Entered ${goal.text} in ${item.name} in ${proc}.` };
      }
      if (typeof item.value === "string" && item.value.length > 0 && item.value !== goal.text) {
        return { action: "fail", message: `${item.name} already contains text in ${proc}.` };
      }
      return { action: "type", item, text: goal.text || "", key: itemKey(item) };
    }
  }
  if (goal.mode === "read") {
    const matches = rank(items, goal.target, (c) => ["Edit", "Document", "Text", "ListItem", "DataItem", "TreeItem"].includes(c.type), visited);
    if (matches.length) {
      const pick = topUnique(matches);
      if (pick.error) return { action: "fail", message: pick.error };
      return { action: "read", item: pick.top!, key: itemKey(pick.top!) };
    }
    return { action: "read", key: "read:window" };
  }
  if (goal.mode === "invoke") {
    const actions = rank(items, goal.target, (c) => ["Button", "SplitButton", "MenuItem", "Hyperlink", "ListItem", "TabItem", "CheckBox"].includes(c.type), visited);
    if (actions.length) {
      const pick = topUnique(actions);
      if (pick.error) return { action: "fail", message: pick.error };
      const item = pick.top!;
      if (item.type === "MenuItem") {
        if (item.expand === "Expanded" || item.selected === true) return { action: "done", control: item.name, message: `${item.name} is already open in ${proc}.` };
        return { action: "expand", item, key: itemKey(item) };
      }
      if (item.type === "ListItem" || item.type === "TabItem") {
        if (item.selected === true) return { action: "done", control: item.name, message: `${item.name} is already selected in ${proc}.` };
        return { action: "select", item, key: itemKey(item) };
      }
      if (item.type === "CheckBox") {
        if (item.toggle === "On") return { action: "done", control: item.name, message: `${item.name} is already on in ${proc}.` };
        if (typeof item.toggle === "string") return { action: "set", item, desired: true, key: itemKey(item) };
      }
      return { action: "click", item, key: itemKey(item) };
    }
    const labels = rank(items, goal.target, (c) => c.type === "Text", visited);
    if (labels.length) {
      const pick = topUnique(labels);
      if (pick.error) return { action: "fail", message: pick.error };
      return { action: "click", item: pick.top!, key: itemKey(pick.top!) };
    }
  }
  if (goal.mode === "search") {
    const fieldTarget = goal.target && !/^\s*$/.test(goal.target) ? goal.target : "search";
    // A browser address bar is navigation, not a page search field.
    const isAddressBar = (c: GoalCandidate) => /\baddress(?:\s+and\s+search)?\s+bar\b|search or enter (?:web )?address/i.test(c.name);
    const edits = rank(items, fieldTarget, (c) => c.type === "Edit" && !isAddressBar(c), visited);
    // A search goal commonly means the search field even when its accessible
    // name says "Search box" and the request named only the text.
    const searchWords = ["search", "find", "look up"];
    const searchEdits = items.filter((c) => usable(c) && c.type === "Edit" && !visited.has(itemKey(c)) && !isAddressBar(c) &&
      searchWords.some((w) => labelScore(w, c.name) >= 0.8));
    const pool = edits.length ? edits : searchEdits.map((item) => ({ item, score: labelScore("search", item.name) }));
    if (pool.length) {
      const pick = topUnique(pool);
      if (pick.error) return { action: "fail", message: pick.error };
      const item = pick.top!;
      if (typeof item.value === "string" && item.value === goal.text) {
        return { action: "done", control: item.name, message: `Searched for ${goal.text} in ${proc}.` };
      }
      if (typeof item.value === "string" && item.value.length > 0 && item.value !== goal.text) {
        return { action: "fail", message: `${item.name} already contains text in ${proc}.` };
      }
      return { action: "type", item, text: goal.text || "", key: itemKey(item) };
    }
  }
  return { action: "explore", key: "explore" };
}

// ── Goal-level grammar (general verbs + roles; no per-app rules) ─────────────

const GOAL_BLOCK = /\b(?:send|submit|buy|purchase|delete|remove|destroy|install|uninstall|transfer|confirm|pay|password|passcode|secret|token|credential|shutdown|shut down|restart|reboot|format|close|quit|save|print|publish|share|checkout|order|reset|erase|clear|update|upgrade|sign out|log out|firewall|antivirus)\b/i;
// A read-only goal may name a label such as "Print Spooler" or "Save".
const READ_BLOCK = /\b(?:send|submit|delete|remove|erase|destroy|uninstall|install|transfer|confirm|buy|purchase|pay|password|passcode|secret|token|credential|shutdown|restart|format|publish|share|sign out|log out|firewall|antivirus)\b/i;

const DISABLE_VERBS = /^(?:turn|switch|set)\s+(?:the\s+)?(.+?)\s+(on|off)\b/i;
const ENABLE_VERBS = /^(enable|disable|activate|deactivate)\s+(?:the\s+)?(.+)$/i;
const SEARCH_VERBS = /^(?:search|look up|find)\b/i;
const SHOW_VERBS = /^(?:show|display|go to|navigate to|bring up|reveal|open|switch to)\b/i;
const PUT_VERBS = /^(?:put|change|switch|set)\s+(?:the\s+)?([\p{L}\p{N} ._-]+?)\s+(?:in|into|to)\s+(?:the\s+)?(.+)$/iu;

function cleanClause(s: string): string {
  return s.trim().replace(/^(?:now |also |then |please |can you |could you )+/i, "").replace(/[.!?]+$/, "").trim();
}

/**
 * Interpret one natural-language clause as a goal. Returns null when the
 * clause is not a UI goal. App names must resolve through the caller's
 * existing app registry/context; this function never invents one.
 */
export function interpretGoal(clause: string, opts: { appName: (s: string) => string | undefined; appContext?: string | null }): GoalSpec | null {
  const text = cleanClause(clause);
  if (!text || text.length > 140 || GOAL_BLOCK.test(text)) return null;
  const resolveApp = (raw: string | undefined): string | undefined => {
    if (raw) {
      const named = opts.appName(raw.replace(/^(?:the|my)\s+/i, "").trim());
      if (named) return named;
    }
    return opts.appContext || undefined;
  };

  const unquote = (s: string) => s.trim().replace(/^["'\u201c\u201d]+|[\"'\u201c\u201d]+$/g, "").trim();
  const splitTrailingApp = (rest: string): { target: string; appRaw?: string } => {
    const direct = opts.appName(rest.trim());
    if (direct) return { target: "document", appRaw: rest.trim() };
    const m = rest.match(/^(.+?)\s+(?:in|on|inside|from|of|for)\s+(?:the\s+)?([\p{L}\p{N} ._-]+)$/iu);
    if (m && opts.appName(m[2].trim())) return { target: m[1].trim(), appRaw: m[2].trim() };
    return { target: rest.trim() };
  };
  // 0. Generic composable input/read/invoke goals. These are shared primitives,
  // not per-application handlers; they work against any observed interface.
  const inputVerb = text.match(/^(?:type|write|enter|put)\s+(.+?)\s+(?:into|in|to)\s+(?:the\s+)?(.+)$/i);
  if (inputVerb) {
    const textValue = unquote(inputVerb[1]);
    const { target, appRaw } = splitTrailingApp(inputVerb[2].trim());
    const app = resolveApp(appRaw);
    if (app && textValue && textValue.length <= 300 && targetTokens(target).length && !SENSITIVE.test(textValue) && !GOAL_BLOCK.test(textValue)) {
      return { app, mode: "input", target, text: textValue };
    }
  }
  const readVerb = text.match(/^(?:read|extract|get|summari[sz]e)\s+(?:the\s+)?([\p{L}\p{N} ._'-]+)$/iu);
  if (readVerb) {
    const rest = readVerb[1].trim();
    const { target, appRaw } = splitTrailingApp(rest);
    const app = resolveApp(appRaw);
    if (app && targetTokens(target).length && !SENSITIVE.test(target)) return { app, mode: "read", target };
  }
  const invokeVerb = text.match(/^(?:invoke|trigger|activate|run|press)\s+(?:the\s+)?([\p{L}\p{N} ._'-]+?)(?:\s+(?:in|on|inside)\s+(?:the\s+)?([\p{L}\p{N} ._-]+))?$/iu);
  if (invokeVerb) {
    const appRaw = invokeVerb[2];
    const app = appRaw ? opts.appName(appRaw.trim()) : opts.appContext || undefined;
    const target = invokeVerb[1].trim();
    if (app && targetTokens(target).length && !GOAL_BLOCK.test(target)) return { app, mode: "invoke", target };
  }

  // 1. State goals: "turn off notifications in Settings", "turn on Fill in
  //    Paint", "disable X in App", "turn notifications off in Settings".
  const splitApp = (rest: string): { target: string; appRaw?: string } => {
    const inApp = rest.match(/^(.+?)\s+(?:in|on|inside|for)\s+(?:the\s+)?([\p{L}\p{N} ._-]+)$/iu);
    if (inApp && opts.appName(inApp[2])) return { target: inApp[1].trim(), appRaw: inApp[2].trim() };
    return { target: rest.trim() };
  };
  const stateVerb = text.match(/^(?:turn|switch|set|power)\s+(on|off)\s+(?:the\s+)?(.+)$/i);
  if (stateVerb) {
    const { target, appRaw } = splitApp(stateVerb[2]);
    const app = resolveApp(appRaw);
    if (app && targetTokens(target).length && !/^(?:it|this|that|them)$/i.test(target)) {
      return { app, mode: "set_state", target, desired: stateVerb[1].toLowerCase() === "on" };
    }
    return null;
  }
  let m = text.match(DISABLE_VERBS);
  if (m) {
    let target = m[1].trim();
    let appRaw: string | undefined;
    const after = text.match(/(?:on|off)\s+(?:in|on|inside|for)\s+(?:the\s+)?([\p{L}\p{N} ._-]+)$/iu)?.[1];
    if (after && opts.appName(after)) appRaw = after;
    else {
      const sp = splitApp(target);
      target = sp.target;
      appRaw = sp.appRaw;
    }
    const app = resolveApp(appRaw);
    if (app && targetTokens(target).length && !/^(?:it|this|that|them)$/i.test(target)) {
      return { app, mode: "set_state", target, desired: m[2].toLowerCase() === "on" };
    }
    return null;
  }
  m = text.match(ENABLE_VERBS);
  if (m) {
    const { target, appRaw } = splitApp(m[2]);
    const app = resolveApp(appRaw);
    const desired = /^(enable|activate)$/i.test(m[1]);
    if (app && targetTokens(target).length && !/^(?:it|this|that|them)$/i.test(target)) {
      return { app, mode: "set_state", target, desired };
    }
    return null;
  }

  // 2. Search/type goals naming an app: "search Settings for mouse",
  //    "search for mouse in Settings".
  if (SEARCH_VERBS.test(text)) {
    m = text.match(/^(?:search|look up)\s+(?:for\s+)?(.+?)\s+(?:in|on|using)\s+(?:the\s+)?([\p{L}\p{N} ._-]+)$/iu);
    if (m && opts.appName(m[2])) {
      const textValue = m[1].replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, "").trim();
      if (textValue && textValue.length <= 80 && !GOAL_BLOCK.test(textValue) && !SENSITIVE.test(textValue)) {
        return { app: opts.appName(m[2])!, mode: "search", target: "search", text: textValue };
      }
    }
    m = text.match(/^(?:search|look up|find)\s+(?:(?:in|on)\s+)?(?:the\s+)?([\p{L}\p{N} ._-]+?)\s+for\s+(.+)$/iu);
    if (m && opts.appName(m[1])) {
      const textValue = m[2].replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, "").trim();
      if (textValue && textValue.length <= 80 && !GOAL_BLOCK.test(textValue) && !SENSITIVE.test(textValue)) {
        return { app: opts.appName(m[1])!, mode: "search", target: "search", text: textValue };
      }
    }
  }

  // 3. Switch an app into a mode/view: "put Calculator into Scientific mode",
  //    "switch Clock to Stopwatch".
  m = text.match(PUT_VERBS);
  if (m) {
    const app = opts.appName(m[1]);
    const rawTarget = m[2].trim();
    const target = rawTarget.replace(/\b(?:page|tab|section|panel|screen|view|menu)\b\s*$/i, "").trim() || rawTarget;
    if (app && targetTokens(target).length) {
      return { app, mode: "navigate", target };
    }
  }

  // 4. Navigation goals: "show the stopwatch in Clock", "go to the Apps page
  //    in Settings", "open Notifications in Settings".
  if (SHOW_VERBS.test(text)) {    const withoutVerb = text.replace(SHOW_VERBS, "").trim().replace(/^me\s+/i, "");
    let target = withoutVerb.replace(/^(?:the|my)\s+/i, "");
    let appRaw: string | undefined;
    // Split the rightmost explicit app suffix only when it resolves to a
    // known app. A naive split on every "in" broke targets such as "Sign in".
    const appMatch = target.match(/^(.+)\s+(?:in|on|of|inside|for)\s+(?:the\s+)?([\p{L}\p{N} ._-]+)$/iu);
    if (appMatch) {
      const candidateApp = appMatch[2].trim().replace(/^(?:the|my)\s+/i, "");
      if (opts.appName(candidateApp)) {
        appRaw = candidateApp;
        target = appMatch[1].trim();
      }
    }
    const app = resolveApp(appRaw);
    const cleaned = target.replace(/\b(?:page|tab|section|panel|screen|view|menu)\b/gi, " ").replace(/\s+/g, " ").trim();
    if (app && targetTokens(cleaned).length) {
      // Never turn a folder or website request into a UI goal.
      if (/^(?:downloads?|documents?|desktop|pictures?|music|videos?)$/i.test(cleaned) && !/\b(?:page|tab|section|panel|screen|view|menu)\b/i.test(target)) return null;
      return { app, mode: "navigate", target: cleaned };
    }
  }
  return null;
}

/** Validate a goal descriptor at the router boundary before it can act. */
export function validateGoalSpec(query: string, spec: GoalSpec): boolean {
  if (!spec || !["set_state", "navigate", "search", "input", "read", "invoke"].includes(spec.mode)) return false;
  if (typeof spec.app !== "string" || spec.app.length < 2) return false;
  if (typeof spec.target !== "string" || !spec.target.trim() || spec.target.length > 70) return false;
  if (/\b(?:password|passcode|secret|token|credential|api[_ -]?key)\b/i.test(spec.target)) return false;
  const block = spec.mode === "read" ? READ_BLOCK : GOAL_BLOCK;
  if (block.test(spec.target)) return false;
  if (spec.mode === "search" || spec.mode === "input") {
    const limit = spec.mode === "input" ? 300 : 80;
    if (typeof spec.text !== "string" || !spec.text.trim() || spec.text.length > limit) return false;
    if (SENSITIVE.test(spec.text) || /[\x00-\x1f]/.test(spec.text)) return false;
    if (!normalizeGoalText(query).includes(normalizeGoalText(spec.text).slice(0, 40))) return false;
  }
  if (spec.mode === "set_state" && typeof spec.desired !== "boolean") return false;
  const parts = query.split(/(?:,\s*(?:then\s+|while\s+)?|;\s*(?:then\s+)?|\s+(?:while|then)\s+)/i).filter((p) => p.trim());
  const wanted = normalizeGoalText(spec.target + " " + (spec.text || ""));
  const relevant = parts.find((p) => {
    const n = normalizeGoalText(p);
    return wanted && (n.includes(normalizeGoalText(spec.target)) || (spec.text && n.includes(normalizeGoalText(spec.text))));
  });
  if (block.test(relevant || query)) return false;
  return true;
}
