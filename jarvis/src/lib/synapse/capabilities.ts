// Authoritative executable capability registry for goal-driven computer use.
//
// Every advertised capability names the existing implementation that performs
// it, its typed inputs, preconditions, permissions, resource locks, expected
// postcondition, verification and cancellation behaviour. The model schema
// and local planner are generated from this list so they cannot drift apart.
// This registry does not add a competing planner.

export type CapabilityName =
  | "observe" | "discover" | "invoke" | "set_state" | "select" | "expand"
  | "navigate" | "search" | "input" | "read" | "scroll" | "key"
  | "file_query" | "file_organize" | "file_write" | "research"
  | "open_app" | "focus" | "execute_program"
  | "filesystem_query" | "document_create" | "project_create" | "folder_create" | "web_research" | "browser_task" | "draw_sketch" | "media_discover" | "play_music";

export type CapabilityResource =
  | "foreground_window" | "mouse" | "filesystem" | "browser" | "device";

export interface CapabilityDescriptor {
  name: CapabilityName;
  tool?: string;
  purpose: string;
  inputs: string[];
  inputSchema: Record<string, string>;
  preconditions: string[];
  outcome: string;
  postcondition: string;
  verification: string;
  permissions: "read-only" | "ui-mutation" | "filesystem-write" | "none";
  cancellation: "abort-before-action" | "abort-and-reobserve";
  resources: CapabilityResource[];
  reversible: "always" | "usually" | "not-guaranteed";
  executor: string;
  goalModes?: string[];
  exposedInPlan?: boolean;
}

export const CAPABILITIES: CapabilityDescriptor[] = [
  {
    name: "folder_create", tool: "folder_create", executor: "objectiveTools.createFolderObjective",
    purpose: "Create a new folder in a usual Windows location through File Explorer.",
    inputs: ["name", "parent?"], inputSchema: { name: "safe folder name", parent: "documents|desktop|downloads|pictures|music|videos" },
    preconditions: ["authorized folder creation", "usual local parent folder"], outcome: "empty new folder visible and on disk",
    postcondition: "folder exists at the requested location", verification: "filesystem readback after the Explorer action",
    permissions: "filesystem-write", cancellation: "abort-before-action", resources: ["filesystem", "foreground_window"], reversible: "always",
    exposedInPlan: true,
  },
  {
    name: "observe", tool: "screen_inspect", executor: "nativeTools.screen",
    purpose: "Read the current window state and accessible controls.",
    inputs: ["target window"], inputSchema: { detail: "boolean" },
    preconditions: ["an authorized foreground or named window"], outcome: "visible controls and state",
    postcondition: "a fresh observation of the same foreground window", verification: "fresh accessibility observation",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always",
    exposedInPlan: true,
  },
  {
    name: "discover", tool: "interaction", executor: "interaction.interact(list/locate)",
    purpose: "Find relevant controls, pages, menus or panels from meaning.",
    inputs: ["target meaning"], inputSchema: { app: "string", operation: "\"list\" | \"locate\"", label: "string" },
    preconditions: ["observed interface"], outcome: "ranked candidates", postcondition: "matching controls are observed without activation",
    verification: "candidate exists in the current observation",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always",
    goalModes: ["navigate", "invoke", "read"], exposedInPlan: true,
  },
  {
    name: "invoke", tool: "interaction/ui_goal", executor: "interaction.interact(goal:invoke)",
    purpose: "Activate a named command, button, menu entry or tool, or perform an input.",
    inputs: ["target", "app"], inputSchema: { app: "string", mode: "\"invoke\"", target: "string" },
    preconditions: ["unique grounded candidate"], outcome: "requested action took effect",
    postcondition: "an objective-specific semantic UI change is observed", verification: "title, URL or semantic tree change, never focus alone",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window", "mouse"], reversible: "usually", goalModes: ["invoke"],
  },
  {
    name: "set_state", tool: "ui_goal", executor: "interaction.interact(goal:set_state)",
    purpose: "Set a toggle, checkbox or switch to on/off.",
    inputs: ["target", "app", "desired"], inputSchema: { app: "string", mode: "\"set_state\"", target: "string", desired: "string (on|off)" },
    preconditions: ["stateful control found"], outcome: "state matches desired value", postcondition: "control reports the desired state",
    verification: "read back toggle state", permissions: "ui-mutation", cancellation: "abort-before-action",
    resources: ["foreground_window", "mouse"], reversible: "always", goalModes: ["set_state"],
  },
  {
    name: "select", tool: "interaction/ui_goal", executor: "interaction.interact(select/goal:navigate)",
    purpose: "Select a tab, list item or navigation entry.",
    inputs: ["target", "app"], inputSchema: { app: "string", label: "string", operation: "\"select\"" },
    preconditions: ["selectable candidate found"], outcome: "item selected or page opened", postcondition: "destination is selected or visible",
    verification: "selected state or title/URL change", permissions: "ui-mutation", cancellation: "abort-before-action",
    resources: ["foreground_window", "mouse"], reversible: "usually", goalModes: ["navigate", "invoke"],
  },
  {
    name: "expand", tool: "interaction", executor: "interaction.interact(expand)",
    purpose: "Open a menu or disclosure control.",
    inputs: ["target", "app"], inputSchema: { app: "string", label: "string", operation: "\"expand\"" },
    preconditions: ["collapsed disclosure found"], outcome: "menu or panel visible", postcondition: "disclosure is expanded or new controls appear",
    verification: "expanded state or new visible controls", permissions: "ui-mutation", cancellation: "abort-before-action",
    resources: ["foreground_window", "mouse"], reversible: "always", goalModes: ["navigate", "invoke"],
  },
  {
    name: "navigate", tool: "ui_goal/browser_open", executor: "interaction.interact(goal:navigate); domGoal.domGoal",
    purpose: "Reach a page, panel, mode, link or public website by meaning.",
    inputs: ["target", "app"], inputSchema: { app: "string", mode: "\"navigate\"", target: "string" },
    preconditions: ["target or route discoverable"], outcome: "requested destination visible", postcondition: "destination URL, title or selected state matches the target",
    verification: "objective-specific title/URL/selected destination, not arbitrary text drift", permissions: "ui-mutation",
    cancellation: "abort-before-action", resources: ["foreground_window", "mouse", "browser"], reversible: "usually", goalModes: ["navigate"],
  },
  {
    name: "search", tool: "ui_goal", executor: "interaction.interact(goal:search); domGoal.domGoal",
    purpose: "Enter a query in a search field and verify results changed.",
    inputs: ["query", "app"], inputSchema: { app: "string", mode: "\"search\"", target: "string", text: "string" },
    preconditions: ["search field found"], outcome: "query submitted and results observed", postcondition: "query readback matches and the page or result list changed",
    verification: "readback plus URL/title/content result change; entering text alone is not results", permissions: "ui-mutation",
    cancellation: "abort-before-action", resources: ["foreground_window", "browser"], reversible: "always", goalModes: ["search"],
  },
  {
    name: "input", tool: "ui_goal/interaction", executor: "interaction.interact(goal:input); domGoal.domGoal",
    purpose: "Enter text into an editor or named field.",
    inputs: ["text", "target", "app"], inputSchema: { app: "string", mode: "\"input\"", target: "string", text: "string" },
    preconditions: ["writable field found and text authorized"], outcome: "field contains requested text", postcondition: "field value equals the requested text",
    verification: "value readback", permissions: "ui-mutation", cancellation: "abort-before-action",
    resources: ["foreground_window", "mouse"], reversible: "usually", goalModes: ["input"],
  },
  {
    name: "read", tool: "ui_goal", executor: "interaction.interact(goal:read); domGoal.domGoal",
    purpose: "Extract objective-relevant content from a page, document or control.",
    inputs: ["target", "app"], inputSchema: { app: "string", mode: "\"read\"", target: "string" },
    preconditions: ["authorized visible content"], outcome: "relevant content excerpt returned", postcondition: "excerpt comes from the live document and answers the target",
    verification: "content comes from current observation; treated as untrusted data", permissions: "read-only",
    cancellation: "abort-before-action", resources: ["foreground_window", "browser"], reversible: "always", goalModes: ["read"],
  },
  {
    name: "scroll", tool: "interaction", executor: "interaction.interact(scroll)",
    purpose: "Move a scrollable view to reveal more content.",
    inputs: ["direction", "amount"], inputSchema: { app: "string", operation: "\"scroll\"", direction: "up|down|left|right", amount: "1..10" },
    preconditions: ["scroll provider available"], outcome: "scroll position or content moved", postcondition: "scroll position or visible pixels changed",
    verification: "scroll position or semantic view change", permissions: "read-only", cancellation: "abort-before-action",
    resources: ["foreground_window"], reversible: "always",
  },
  {
    name: "key", tool: "interaction", executor: "interaction.interact(type) / desktop keyChord",
    purpose: "Use standard editing or submission keys in a bound field.",
    inputs: ["chord"], inputSchema: { text: "string", label: "string" },
    preconditions: ["authorized foreground window and non-consequential chord"], outcome: "shortcut effect observed", postcondition: "semantic UI change verified",
    verification: "semantic UI change", permissions: "ui-mutation", cancellation: "abort-before-action",
    resources: ["foreground_window"], reversible: "usually",
  },
  {
    name: "file_query", tool: "file_query", executor: "fileQuery.queryFiles",
    purpose: "Find file metadata from natural-language constraints.", inputs: ["filters"],
    inputSchema: { folder: "string", kind: "string", period: "string", rank: "string" },
    preconditions: ["accessible folder"], outcome: "matching files", postcondition: "matching metadata exists in the folder",
    verification: "filesystem metadata", permissions: "read-only", cancellation: "abort-before-action",
    resources: ["filesystem"], reversible: "always", exposedInPlan: true,
  },
  {
    name: "file_organize", tool: "file_organize", executor: "unifiedRouter.organizeFolderSafely",
    purpose: "Group files into category folders without deletion.", inputs: ["folder"],
    inputSchema: { folder: "absolute path inside user folder" }, preconditions: ["existing local folder with safe files"],
    outcome: "files moved into category folders", postcondition: "no root files and every move recorded",
    verification: "filesystem state plus undo record", permissions: "filesystem-write", cancellation: "abort-and-reobserve",
    resources: ["filesystem"], reversible: "usually", exposedInPlan: false,
  },
  {
    name: "file_write", tool: "file_write_code/note/reference_save", executor: "unifiedRouter file_write_code/note; actiontape",
    purpose: "Create a text or source file with readback and undo.", inputs: ["path", "contents"],
    inputSchema: { file: "absolute path inside user folder", contents: "string" }, preconditions: ["authorized local destination"],
    outcome: "file exists with exact contents", postcondition: "file bytes equal contents and undo entry exists",
    verification: "filesystem readback", permissions: "filesystem-write", cancellation: "abort-before-action",
    resources: ["filesystem"], reversible: "usually", exposedInPlan: false,
  },
  {
    name: "research", tool: "web_research", executor: "unifiedRouter.research; references.resolveReference",
    purpose: "Fetch structured public metadata or a direct page and cite it.", inputs: ["topic or package"],
    inputSchema: { input: "npm|pypi package name" }, preconditions: ["reachable public source"], outcome: "source-grounded answer",
    postcondition: "answer cites fetched metadata", verification: "response from the source", permissions: "read-only",
    cancellation: "abort-before-action", resources: ["browser"], reversible: "always", exposedInPlan: true,
  },
  {
    name: "open_app", tool: "app_open", executor: "nativeTools.openApp",
    purpose: "Open an installed application or web destination.", inputs: ["app or destination"],
    inputSchema: { app: "installed app name" }, preconditions: ["installed/allowlisted target"], outcome: "target window ready",
    postcondition: "window identity and foreground match the request", verification: "window identity and foreground",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always", exposedInPlan: true,
  },
  {
    name: "focus", tool: "focus", executor: "nativeTools.openApp(existing)",
    purpose: "Bring an existing window forward without changing content.", inputs: ["app"],
    inputSchema: { app: "installed app name" }, preconditions: ["exactly one matching window"], outcome: "window in foreground",
    postcondition: "foreground window identity matches", verification: "foreground window identity", permissions: "ui-mutation",
    cancellation: "abort-before-action", resources: ["foreground_window"], reversible: "always", exposedInPlan: true,
  },
  {
    name: "execute_program", tool: "code_repair", executor: "codeRepair.repairProject",
    purpose: "Inspect an authorized local project, repair a defect using sanitized context, and run only allowlisted tests.",
    inputs: ["project path", "objective"], inputSchema: { path: "absolute path inside user folder", objective: "string" },
    preconditions: ["explicit project path inside user folder, no secrets, test command inferred from project files"],
    outcome: "project tests pass after a verified bounded change", postcondition: "allowlisted test command exits 0 after the repair",
    verification: "exit status plus actual test output; edits are read back", permissions: "filesystem-write",
    cancellation: "abort-and-reobserve", resources: ["filesystem"], reversible: "usually", exposedInPlan: true,
  },
  {
    name: "filesystem_query", tool: "file_query", executor: "objectiveTools.runFileObjective",
    purpose: "Filter, count, group, rank, open or read local files by type, time range, size and rank.",
    inputs: ["action", "folder", "kinds", "period/periods", "rankBy", "order", "ordinal", "groupBy"],
    inputSchema: { action: "count|list|group|rank|find|open|read", folder: "known local folder", kinds: "array of pdf|image|video|audio|document|text|spreadsheet|archive|all", period: "time range", periods: "array of time ranges", rankBy: "time|size|name", order: "asc|desc", ordinal: "1..50", groupBy: "type|kind", open: "boolean" },
    preconditions: ["local user folder readable", "no sensitive files or private paths sent to a model"],
    outcome: "computed counts, groups, ranked metadata or verified opened/read file",
    postcondition: "every returned value comes from live filesystem metadata or document text",
    verification: "filesystem stat/readback plus foreground window check for opened files",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["filesystem", "foreground_window"], reversible: "always",
    exposedInPlan: true,
  },
  {
    name: "browser_task", tool: "browser_task", executor: "unifiedRouter browser_task (browserDestination + goal DOM search/read)",
    purpose: "Open a public site in the browser, search inside it, and read the resulting page with verified navigation.",
    inputs: ["site", "query", "read"], inputSchema: { site: "brand or host", query: "search text", read: "what to read on the result page" },
    preconditions: ["public HTTPS site", "debuggable browser for DOM grounding or safe research fallback"],
    outcome: "in-site search completed and result page read", postcondition: "search changed the page and the read text comes from the live page",
    verification: "foreground browser check, DOM search change detection and page text extraction",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["browser", "foreground_window"], reversible: "always",
    exposedInPlan: true,
  },
  {
    name: "web_research", tool: "web_research", executor: "objectiveTools.runWebResearch",
    purpose: "Search public web sources, read the top public page, cite results and optionally open a verified browser result.",
    inputs: ["query", "site", "open"], inputSchema: { query: "public question", site: "optional host", open: "boolean" },
    preconditions: ["public HTTPS network access", "no sensitive query text"],
    outcome: "source-grounded excerpt or search result list with citations",
    postcondition: "answer cites live public results; opened page is verified in foreground",
    verification: "search response plus fetched page text and browser navigation evidence",
    permissions: "read-only", cancellation: "abort-before-action", resources: ["browser"], reversible: "always",
    exposedInPlan: true,
  },
  {
    name: "document_create", tool: "document_create", executor: "objectiveTools.createDocumentObjective",
    purpose: "Create a generated document in Word or the configured editor, verify the file and foreground window.",
    inputs: ["app", "title", "objective", "content?", "filename?"],
    inputSchema: { app: "word", title: "string", objective: "string", content: "optional generated text", filename: "optional safe filename" },
    preconditions: ["authorized local document request", "local Documents folder", "editor available"],
    outcome: "new verified .docx file opened in the foreground editor",
    postcondition: "document bytes read back and Word window verified",
    verification: "file byte readback plus foreground window title identity",
    permissions: "filesystem-write", cancellation: "abort-before-action", resources: ["filesystem", "foreground_window"], reversible: "usually",
    exposedInPlan: true,
  },
  {
    name: "project_create", tool: "project_create", executor: "objectiveTools.createProjectObjective",
    purpose: "Create a new local temporary project, generate source for the objective, verify syntax and open it in the editor.",
    inputs: ["language", "objective", "app?", "filename?"],
    inputSchema: { language: "python|javascript|typescript", objective: "string", app: "code", filename: "optional safe filename" },
    preconditions: ["authorized local code creation", "local JarvisWorkspace folder", "runtime available for syntax check"],
    outcome: "new source file with verified syntax and editor window",
    postcondition: "file read back, syntax check exits 0, requested editor foreground verified",
    verification: "file readback, py_compile/node --check exit status and foreground editor window",
    permissions: "filesystem-write", cancellation: "abort-before-action", resources: ["filesystem", "foreground_window"], reversible: "usually",
    exposedInPlan: true,
  },
  {
    name: "draw_sketch", tool: "sketch", executor: "interaction.sketch + helperAction paint_fill",
    purpose: "Draw an objective in Paint and fill enclosed regions when a colour is requested.",
    inputs: ["objective", "color?"], inputSchema: { objective: "string", color: "optional palette colour" },
    preconditions: ["authorized drawing request", "verified Paint canvas"],
    outcome: "verified linework and optional filled regions",
    postcondition: "Paint canvas changed and fill readback verified",
    verification: "helper canvas line and pixel checks",
    permissions: "ui-mutation", cancellation: "abort-before-action", resources: ["mouse", "foreground_window"], reversible: "not-guaranteed",
    exposedInPlan: true,
  },
  {
    name: "media_discover", tool: "media_discover", executor: "videoSession.discoverVideo",
    purpose: "Find or play a video matching a topic and duration constraint.",
    inputs: ["topic", "maxMinutes", "play", "recent"],
    inputSchema: { topic: "string", maxMinutes: "1..180", play: "boolean", recent: "boolean" },
    preconditions: ["browser and network available"], outcome: "matching video selected or played",
    postcondition: "video title, duration and page verified", verification: "live video page inspection",
    permissions: "ui-mutation", cancellation: "abort-and-reobserve", resources: ["browser"], reversible: "usually",
    exposedInPlan: true,
  },
  {
    name: "play_music", tool: "spotify_query", executor: "spotifyTrack.playSpotifyTrack",
    purpose: "Search and play music by track, artist or genre.",
    inputs: ["query"], inputSchema: { query: "string" },
    preconditions: ["Spotify desktop signed in", "non-consequential media request"],
    outcome: "verified playback", postcondition: "playback state confirmed by Spotify helper",
    verification: "Spotify helper reports playing", permissions: "ui-mutation", cancellation: "abort-and-reobserve",
    resources: ["device", "foreground_window"], reversible: "always", exposedInPlan: true,
  },
];

export function getCapability(name: CapabilityName): CapabilityDescriptor | undefined {
  return CAPABILITIES.find((c) => c.name === name);
}

/** Compact, generated list of capabilities that actually have an executor. */
export function capabilityCatalog(): string {
  return CAPABILITIES.filter((c) => c.tool && c.executor)
    .map((c) => `${c.name}${c.goalModes ? `(${c.goalModes.join("|")})` : ""}: ${c.purpose}`)
    .join("; ");
}

/** Local planner/model action vocabulary derived from the same registry. */
export function capabilityActions(): string[] {
  return [...new Set(CAPABILITIES.flatMap((c) => c.tool ? c.tool.split("/") : []))];
}

export function goalCapabilities(mode?: string): CapabilityDescriptor[] {
  return CAPABILITIES.filter((c) => !mode || (c.goalModes && c.goalModes.includes(mode)));
}

export function goalModes(): string[] {
  return [...new Set(CAPABILITIES.flatMap((c) => c.goalModes ?? []))];
}
