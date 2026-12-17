// Offline element detection.
//
// The vision models are a free-tier luxury: when every one of them is
// rate-limited, pointing at a button should not stop working. Windows already
// publishes the real UI tree for every app on the desktop — name, control type
// and exact screen rectangle — through UI Automation. No key, no quota, no
// network, and the coordinates are the control's real ones rather than a
// model's guess.
//
// This is discovery, not a per-app table: the tree is read from whatever window
// is in front, and matching happens on the label the caller asks for.

import { runPwsh, sleep, IS_WINDOWS } from "./desktop";

export interface UiElement {
  name: string;
  /** Programmatic control type, e.g. "ControlType.Button". */
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Read the accessible tree of the foreground window.
 *
 * The script is DPI-aware on purpose: UIA reports physical pixels only in a
 * DPI-aware process, and physical pixels are what the click rail and the
 * highlight overlay both use.
 */
const TREE_SCRIPT = [
  "Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes",
  "Add-Type @'",
  "using System;",
  "using System.Runtime.InteropServices;",
  "public class JDpi {",
  '  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  "}",
  "'@",
  "[JDpi]::SetProcessDPIAware() | Out-Null",
  "$h = [JDpi]::GetForegroundWindow()",
  "if ($h -eq [IntPtr]::Zero) { Write-Output 'NO_WINDOW'; exit 0 }",
  "$root = $null",
  "try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($h) } catch { }",
  "if (-not $root) { Write-Output 'NO_ROOT'; exit 0 }",
  "$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker",
  "$out = New-Object System.Collections.ArrayList",
  "function Walk($el, $depth) {",
  "  if ($depth -gt 16 -or $out.Count -ge 1500) { return }",
  "  try {",
  "    $cur = $el.Current",
  "    $name = $cur.Name",
  "    $r = $cur.BoundingRectangle",
  "    $type = $cur.ControlType.ProgrammaticName",
  "    if ($name -and -not $cur.IsOffscreen -and $r.Width -ge 2 -and $r.Height -ge 2) {",
  "      [void]$out.Add([pscustomobject]@{ name = $name; type = $type;",
  "        x = [int][math]::Round($r.X); y = [int][math]::Round($r.Y);",
  "        w = [int][math]::Round($r.Width); h = [int][math]::Round($r.Height) })",
  "    }",
  "  } catch { }",
  "  $c = $null",
  "  try { $c = $walker.GetFirstChild($el) } catch { }",
  "  while ($c) {",
  "    Walk $c ($depth + 1)",
  "    try { $c = $walker.GetNextSibling($c) } catch { $c = $null }",
  "  }",
  "}",
  "Walk $root 0",
  "if ($out.Count -eq 0) { Write-Output 'EMPTY'; exit 0 }",
  "$out | ConvertTo-Json -Compress -Depth 3",
].join("\r\n");

/** Every named, on-screen control in the foreground window. */
export async function listElements(timeoutMs = 12_000): Promise<UiElement[]> {
  if (!IS_WINDOWS) return [];
  // A freshly launched app can have its window on screen before it publishes
  // any controls (Windows 11 Notepad takes a few seconds on a cold start). One
  // retry keeps "this window exposes nothing" from meaning "the app is still
  // starting".
  const first = await readTree(timeoutMs);
  if (first.length) return first;
  await sleep(800);
  return readTree(timeoutMs);
}

async function readTree(timeoutMs: number): Promise<UiElement[]> {
  try {
    const { getWinHelper } = await import("@/lib/synapse/winHelper");
    const res = await getWinHelper().request<{ ok?: boolean; elements?: any[] }>(
      "uia_tree",
      {},
      timeoutMs
    );
    if (res?.ok && Array.isArray(res.elements)) {
      return res.elements
        .map((e: any) => ({
          name: String(e?.name ?? "").trim(),
          type: String(e?.type ?? "").replace("ControlType.", ""),
          x: Number(e?.x ?? 0),
          y: Number(e?.y ?? 0),
          w: Number(e?.w ?? 0),
          h: Number(e?.h ?? 0),
        }))
        .filter((e) => e.name && e.w > 1 && e.h > 1);
    }
  } catch {
    // fall through to PowerShell fallback
  }

  const raw = await runPwsh(TREE_SCRIPT, timeoutMs).catch(() => "");
  if (!raw || raw === "NO_WINDOW" || raw === "NO_ROOT" || raw === "EMPTY") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  return arr
    .map((e: any) => ({
      name: String(e?.name ?? "").trim(),
      type: String(e?.type ?? "").replace("ControlType.", ""),
      x: Number(e?.x ?? 0),
      y: Number(e?.y ?? 0),
      w: Number(e?.w ?? 0),
      h: Number(e?.h ?? 0),
    }))
    .filter((e) => e.name && e.w > 1 && e.h > 1);
}

/** Query the currently focused UI Automation element (via warm helper). */
export async function getFocusedElement(): Promise<UiElement | null> {
  if (!IS_WINDOWS) return null;
  try {
    const { getWinHelper } = await import("@/lib/synapse/winHelper");
    const res = await getWinHelper().request<{ ok?: boolean; focused?: any }>("uia_focused", {}, 4000);
    const f = res?.focused;
    if (!f) return null;
    return {
      name: String(f.name ?? ""),
      type: String(f.type ?? ""),
      x: Number(f.x ?? 0),
      y: Number(f.y ?? 0),
      w: Number(f.w ?? 0),
      h: Number(f.h ?? 0),
    };
  } catch {
    return null;
  }
}

/** Invoke or set value on a semantic UIA control without moving the mouse. */
export async function invokeElement(opts: {
  name?: string;
  automationId?: string;
  hwnd?: number;
  action?: "invoke" | "value" | "focus";
  value?: string;
}): Promise<{ ok: boolean; method?: string; error?: string }> {
  if (!IS_WINDOWS) return { ok: false, error: "win32 only" };
  try {
    const { getWinHelper } = await import("@/lib/synapse/winHelper");
    return await getWinHelper().request("uia_invoke", opts as Record<string, unknown>, 5000);
  } catch (e: any) {
    return { ok: false, error: e?.message || "uia_invoke failed" };
  }
}

// ── Matching ────────────────────────────────────────────────────────────────

/** Lowercase, drop ampersand accelerators, unify separators and whitespace. */
function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[._:()[\]{}]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Controls that are actually clickable rank above decorative text. */
const CLICKABLE = new Set([
  "Button",
  "MenuItem",
  "Hyperlink",
  "TabItem",
  "ListItem",
  "TreeItem",
  "Edit",
  "ComboBox",
  "CheckBox",
  "RadioButton",
  "SplitButton",
  "ToolBar",
  "Text",
]);

const STOP = new Set([
  "the",
  "a",
  "an",
  "of",
  "to",
  "in",
  "on",
  "my",
  "your",
  "click",
  "press",
  "button",
  "menu",
  "field",
  "box",
  "the",
  "is",
  "for",
  "and",
]);

function tokens(s: string): string[] {
  return norm(s)
    .split(" ")
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export interface OfflineMatch {
  rect: { x: number; y: number; w: number; h: number };
  label: string;
  confidence: number;
  type: string;
}

/**
 * Find one control by the words used to describe it.
 *
 * Scoring is plain text similarity over the element's accessible name: exact
 * match beats containment, which beats partial token overlap. A clickable
 * control type breaks ties, so "file" prefers the File menu over the word
 * "file" inside a document.
 */
export function matchElement(target: string, elements: UiElement[]): OfflineMatch | null {
  const t = norm(target);
  if (!t || !elements.length) return null;
  const want = tokens(target);
  if (!want.length) return null;

  let best: { el: UiElement; score: number } | null = null;

  for (const el of elements) {
    const n = norm(el.name);
    if (!n) continue;
    let score = 0;

    if (n === t) score = 1;
    else if (n.startsWith(t) || t.startsWith(n)) score = 0.85;
    else if (n.includes(t)) score = 0.8 - Math.min(0.2, (n.length - t.length) / 200);
    else if (t.includes(n) && n.length >= 3) score = 0.7;
    else {
      const have = tokens(el.name);
      if (!have.length) continue;
      const hits = want.filter((w) => have.some((h) => h === w || h.includes(w) || w.includes(h))).length;
      if (!hits) continue;
      score = (hits / want.length) * 0.62;
    }

    if (CLICKABLE.has(el.type)) score += 0.06;
    // A control spanning the whole screen is a container, not a target.
    if (el.w > 2400 && el.h > 1200) score -= 0.25;

    if (!best || score > best.score) best = { el, score };
  }

  if (!best || best.score < 0.45) return null;
  const { el, score } = best;
  return {
    rect: { x: el.x, y: el.y, w: el.w, h: el.h },
    label: el.name.slice(0, 60),
    confidence: Math.min(0.98, score),
    type: el.type,
  };
}

/**
 * What has the caret right now?
 *
 * Used to decide whether the editor needs a click at all. Clicking a guessed
 * point is how a stray window covering the editor ends up in front — so if the
 * caret is already inside a text control, nothing is clicked.
 */
export async function focusedElementInfo(): Promise<{ type: string; name: string } | null> {
  if (!IS_WINDOWS) return null;
  const script = [
    "Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes",
    "try {",
    "  $el = [System.Windows.Automation.AutomationElement]::FocusedElement",
    "  if ($null -eq $el) { Write-Output 'NONE'; exit 0 }",
    "  $t = $el.Current.ControlType.ProgrammaticName -replace 'ControlType\\.', ''",
    "  $n = $el.Current.Name -replace '[\\r\\n|]', ' '",
    "  Write-Output \"$t|$n\"",
    "} catch { Write-Output 'NONE' }",
  ].join("\r\n");
  const out = await runPwsh(script, 10_000).catch(() => "");
  if (!out || out === "NONE") return null;
  const bar = out.indexOf("|");
  if (bar < 0) return null;
  return { type: out.slice(0, bar).trim(), name: out.slice(bar + 1).trim() };
}

/**
 * The big text surface of an editor window.
 *
 * A freshly opened file can leave focus in the tab bar, the file tree or a
 * welcome page; clicking the document is what puts the caret where it belongs.
 * Picking the largest editable/container area is app-independent and costs no
 * vision call.
 */
export function largestEditable(
  elements: UiElement[],
  screenW: number,
  screenH: number
): UiElement | null {
  const editable = new Set(["Edit", "Document", "Pane", "Text", "Custom"]);
  let best: UiElement | null = null;
  let bestArea = 0;
  for (const el of elements) {
    if (!editable.has(el.type)) continue;
    const area = el.w * el.h;
    if (area < screenW * screenH * 0.1) continue;
    if (area > bestArea) {
      bestArea = area;
      best = el;
    }
  }
  return best;
}

/** Convenience: read the tree once, then match against it. */
export async function findElementOffline(target: string): Promise<OfflineMatch | null> {
  const elements = await listElements();
  return matchElement(target, elements);
}
