// Reusable capability descriptors for goal-driven computer operation.
//
// The router already executes capabilities. This registry gives each reusable
// primitive an explicit contract: inputs, preconditions, expected outcome,
// verification method, permissions, cancellation, resource needs and
// reversibility. It is metadata used by planning/context compression and
// tests; it is not a second planner.

export type CapabilityName =
  | "observe" | "discover" | "invoke" | "set_state" | "select" | "expand"
  | "navigate" | "search" | "input" | "read" | "scroll" | "key"
  | "file_query" | "file_organize" | "file_write" | "research"
  | "open_app" | "focus" | "execute_program";

export interface CapabilityDescriptor {
  name: CapabilityName;
  purpose: string;
  inputs: string[];
  preconditions: string[];
  outcome: string;
  verification: string;
  permissions: "read-only" | "ui-mutation" | "filesystem-write" | "none";
  cancellation: "abort-before-action" | "abort-and-reobserve";
  resources: Array<"foreground_window" | "mouse" | "filesystem" | "browser" | "device">;
  reversible: "always" | "usually" | "not-guaranteed";
  goalModes?: string[];
}

export const CAPABILITIES: CapabilityDescriptor[] = [
  {
    name: "observe", purpose: "Read the current window state and accessible controls.",
    inputs: ["target window"], preconditions: ["an authorized foreground or named window"],
    outcome: "visible controls and state", verification: "fresh accessibility observation",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always",
  },
  {
    name: "discover", purpose: "Find relevant controls, pages, menus or panels from meaning.",
    inputs: ["target meaning"], preconditions: ["observed interface"],
    outcome: "ranked candidates", verification: "candidate exists in the current observation",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always",
  },
  {
    name: "invoke", purpose: "Activate a named command, button, menu entry or tool.",
    inputs: ["target", "app"], preconditions: ["unique grounded candidate"],
    outcome: "requested action took effect", verification: "title or semantic tree change, never focus alone",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window", "mouse"], reversible: "usually", goalModes: ["invoke"],
  },
  {
    name: "set_state", purpose: "Set a toggle, checkbox or switch to on/off.",
    inputs: ["target", "app", "desired"], preconditions: ["stateful control found"],
    outcome: "state matches desired value", verification: "read back toggle state",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window", "mouse"], reversible: "always", goalModes: ["set_state"],
  },
  {
    name: "select", purpose: "Select a tab, list item or navigation entry.",
    inputs: ["target", "app"], preconditions: ["selectable candidate found"],
    outcome: "item selected or page opened", verification: "selected state or title/URL change",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window", "mouse"], reversible: "usually", goalModes: ["navigate", "invoke"],
  },
  {
    name: "expand", purpose: "Open a menu or disclosure control.",
    inputs: ["target", "app"], preconditions: ["collapsed disclosure found"],
    outcome: "menu or panel visible", verification: "expanded state or new visible controls",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window", "mouse"], reversible: "always", goalModes: ["navigate", "invoke"],
  },
  {
    name: "navigate", purpose: "Reach a page, panel, mode or link by meaning.",
    inputs: ["target", "app"], preconditions: ["target or route discoverable"],
    outcome: "requested destination visible", verification: "title/URL change or selected destination state",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window", "mouse"], reversible: "usually", goalModes: ["navigate"],
  },
  {
    name: "search", purpose: "Enter a query in a search field and verify results changed.",
    inputs: ["query", "app"], preconditions: ["search field found"],
    outcome: "query submitted and results observed", verification: "readback plus URL/title/content result change; entering text alone is not results",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always", goalModes: ["search"],
  },
  {
    name: "input", purpose: "Enter text into an editor or named field.",
    inputs: ["text", "target", "app"], preconditions: ["writable field found and text authorized"],
    outcome: "field contains requested text", verification: "value readback",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "usually", goalModes: ["input"],
  },
  {
    name: "read", purpose: "Extract visible content from a page, document or control.",
    inputs: ["target", "app"], preconditions: ["authorized visible content"],
    outcome: "content excerpt returned", verification: "content comes from current observation",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always", goalModes: ["read"],
  },
  {
    name: "scroll", purpose: "Move a scrollable view to reveal more content.",
    inputs: ["direction", "amount"], preconditions: ["scroll provider available"],
    outcome: "scroll position or content moved", verification: "scroll position or semantic view change",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always",
  },
  {
    name: "key", purpose: "Use a keyboard shortcut for standard editing/navigation.",
    inputs: ["chord"], preconditions: ["authorized foreground window and non-consequential chord"],
    outcome: "shortcut effect observed", verification: "semantic UI change",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "usually",
  },
  {
    name: "file_query", purpose: "Find file metadata from natural-language constraints.",
    inputs: ["filters"], preconditions: ["accessible folder"], outcome: "matching files",
    verification: "filesystem metadata", permissions: "read-only", cancellation: "abort-before-action", resources: ["filesystem"], reversible: "always",
  },
  {
    name: "file_organize", purpose: "Group files into category folders without deletion.",
    inputs: ["folder"], preconditions: ["existing local folder"], outcome: "files moved into category folders",
    verification: "filesystem state plus undo record", permissions: "filesystem-write", cancellation: "abort-and-reobserve", resources: ["filesystem"], reversible: "usually",
  },
  {
    name: "file_write", purpose: "Create a text or source file with readback.",
    inputs: ["path", "contents"], preconditions: ["authorized local destination"], outcome: "file exists with exact contents",
    verification: "filesystem readback", permissions: "filesystem-write", cancellation: "abort-before-action", resources: ["filesystem"], reversible: "usually",
  },
  {
    name: "research", purpose: "Fetch structured public metadata or a direct page and cite it.",
    inputs: ["topic or package"], preconditions: ["reachable public source"], outcome: "source-grounded answer",
    verification: "response from the source", permissions: "read-only", cancellation: "abort-before-action", resources: ["browser"], reversible: "always",
  },
  {
    name: "open_app", purpose: "Open an installed application or web destination.",
    inputs: ["app or destination"], preconditions: ["installed/allowlisted target"], outcome: "target window ready",
    verification: "window identity and foreground", permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always",
  },
  {
    name: "focus", purpose: "Bring an existing window forward without changing content.",
    inputs: ["app"], preconditions: ["exactly one matching window"], outcome: "window in foreground",
    verification: "foreground window identity", permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always",
  },
  {
    name: "execute_program", purpose: "Run an authorized program or test in a restricted local runner.",
    inputs: ["command or project"], preconditions: ["explicit authorization and safe arguments"], outcome: "execution result observed",
    verification: "exit status plus actual output", permissions: "filesystem-write", cancellation: "abort-and-reobserve", resources: ["filesystem"], reversible: "not-guaranteed",
  },
];

export function getCapability(name: CapabilityName): CapabilityDescriptor | undefined {
  return CAPABILITIES.find((c) => c.name === name);
}

/** Compact capability list for model context. Contains no app-specific steps. */
export function capabilityCatalog(): string {
  return CAPABILITIES.map((c) => `${c.name}: ${c.purpose}`).join("; ");
}

/** Capability names available for the existing goal-planning modes. */
export function goalCapabilities(mode?: string): CapabilityDescriptor[] {
  return CAPABILITIES.filter((c) => !mode || (c.goalModes && c.goalModes.includes(mode)));
}
