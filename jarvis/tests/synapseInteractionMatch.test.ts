/**
 * Control-label parsing, matching, dynamic grounding and safety checks.
 * Pure and local: no desktop input, no model calls.
 */

import {
  isDisclosureLabel,
  matchControlLabel,
  parseControlLabel,
  validateInteraction,
} from "../src/lib/synapse/interaction";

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

const el = (name: string, type: string, enabled = true) => ({
  name,
  type,
  enabled,
  x: 0,
  y: 0,
  w: 40,
  h: 20,
});

async function main() {
  console.log("\n1. Label role suffix parsing");
  const menuItem = parseControlLabel("Select all menu item");
  check("menu item suffix separates name and role", menuItem.base === "Select all" && menuItem.hasRole && Boolean(menuItem.types?.includes("MenuItem")), JSON.stringify(menuItem));
  const button = parseControlLabel("New button");
  check("button suffix separates name and role", button.base === "New" && Boolean(button.types?.includes("Button")), JSON.stringify(button));
  const plain = parseControlLabel("Search");
  check("plain label has no role suffix", plain.base === "Search" && !plain.hasRole && plain.types === undefined);
  const bareRole = parseControlLabel("menu");
  check("a bare role word is not stripped to empty", bareRole.base === "menu" && !bareRole.hasRole);
  const searchBox = parseControlLabel("Search box");
  check("search box maps to an editable text field", searchBox.base === "Search" && Boolean(searchBox.types?.includes("Edit")), JSON.stringify(searchBox));

  console.log("\n2. Locating named controls");
  const notepad = [
    el("Minimize", "Button"),
    el("Select all", "MenuItem"),
    el("Undo", "MenuItem"),
    el("Disable", "MenuItem", false),
  ];
  const selectAll = matchControlLabel(notepad, "Select all menu item", "locate");
  check("locate 'Select all menu item' matches the real control", selectAll.matches.length === 1 && selectAll.matches[0].name === "Select all", JSON.stringify(selectAll.matches));
  const newTab = matchControlLabel([el("New Tab", "Button"), el("Back", "Button")], "New tab button", "locate");
  check("locate 'New tab button' matches New Tab", newTab.matches.length === 1 && newTab.matches[0].name === "New Tab");
  const missing = matchControlLabel(notepad, "Gooseberry button", "locate");
  check("locate returns no match for an absent control", missing.matches.length === 0);
  const disabled = matchControlLabel(notepad, "Disable menu item", "locate");
  check("disabled controls are not matched", disabled.matches.length === 0);

  console.log("\n3. Role-constrained selection and expansion");
  const clock = [el("Alarm", "TabItem"), el("Alarm", "ListItem"), el("Alarm", "Button")];
  const tab = matchControlLabel(clock, "Alarm tab", "select");
  check("select accepts TabItem and ListItem but not Button", tab.matches.length === 2 && tab.matches.every((m) => m.type !== "Button"), JSON.stringify(tab.matches));
  const listSelect = matchControlLabel([el("Timer", "ListItem")], "Timer tab", "select");
  check("select matches a navigation ListItem tab", listSelect.matches.length === 1 && listSelect.matches[0].type === "ListItem");
  const expand = matchControlLabel([el("View", "MenuItem"), el("View", "Button")], "View menu", "expand");
  check("expand only considers menu items", expand.matches.length === 1 && expand.matches[0].type === "MenuItem");

  console.log("\n4. Disclosure controls can expand, arbitrary buttons cannot");
  const navControls = [el("Toggle navigation", "Button"), el("Delete all", "Button"), el("Close", "Button")];
  check("disclosure label detection accepts navigation toggles", isDisclosureLabel("Toggle navigation") && isDisclosureLabel("Show more options") && isDisclosureLabel("navigation pane"));
  check("disclosure label detection rejects normal buttons", !isDisclosureLabel("Delete all") && !isDisclosureLabel("Close") && !isDisclosureLabel("Clear"));
  const expanded = matchControlLabel(navControls, "Toggle navigation button", "expand");
  check("expand matches a named disclosure button", expanded.matches.length === 1 && expanded.matches[0].name === "Toggle navigation", JSON.stringify(expanded.matches));
  const shortExpand = matchControlLabel(navControls, "navigation menu", "expand");
  check("expand matches 'navigation menu' to Toggle navigation", shortExpand.matches.length === 1 && shortExpand.matches[0].name === "Toggle navigation", JSON.stringify(shortExpand.matches));
  const arbitrary = matchControlLabel(navControls, "Delete all button", "expand");
  check("expand never activates an arbitrary button", arbitrary.matches.length === 0, JSON.stringify(arbitrary.matches));
  const stillMenu = matchControlLabel([el("Edit", "MenuItem"), el("Edit", "Button")], "Edit menu", "expand");
  check("normal menu expansion still selects the menu item only", stillMenu.matches.length === 1 && stillMenu.matches[0].type === "MenuItem");

  console.log("\n5. Click and type grounding are role constrained");
  const calc = [el("Seven", "Button"), el("Plus", "Button"), el("Search box, Find a setting", "Edit"), el("Search", "Button")];
  const seven = matchControlLabel(calc, "Seven button", "click");
  check("click matches a Button", seven.matches.length === 1 && seven.matches[0].name === "Seven");
  const clickEdit = matchControlLabel(calc, "Search box", "click");
  check("click never matches a plain Edit field", clickEdit.matches.length === 0, JSON.stringify(clickEdit.matches));
  const typeSearch = matchControlLabel(calc, "Search box", "type");
  check("type matches an Edit field, not a Button", typeSearch.matches.length === 1 && typeSearch.matches[0].type === "Edit", JSON.stringify(typeSearch.matches));
  const typeButton = matchControlLabel(calc, "Seven button", "type");
  check("type never matches a Button", typeButton.matches.length === 0);

  console.log("\n6. Interaction validation and safety");
  const clickOk = validateInteraction("Click the Seven button in Calculator", { app: "Calculator", label: "Seven button", operation: "click" });
  check("safe click request is accepted", clickOk);
  const clickBlocked = validateInteraction("Click the Delete button in Calculator", { app: "Calculator", label: "Delete button", operation: "click" });
  check("consequential click is rejected", !clickBlocked);
  const clickUngrounded = validateInteraction("Click the Seven button in Calculator", { app: "Calculator", label: "Eight", operation: "click" });
  check("ungrounded click label is rejected", !clickUngrounded);
  const typeOk = validateInteraction("Type hello into the Search box in Settings", { app: "Settings", label: "Search box", text: "hello", operation: "type" });
  check("safe grounded typing is accepted", typeOk);
  const typeSecret = validateInteraction("Type mypassword into the Search box in Settings", { app: "Settings", label: "Search box", text: "mypassword", operation: "type" });
  check("typing credentials is rejected", !typeSecret);
  const typeNewline = validateInteraction("Type hello into the Search box in Settings", { app: "Settings", label: "Search box", text: "hello\nworld", operation: "type" });
  check("multiline typing is rejected", !typeNewline);
  const typeUngrounded = validateInteraction("Type hello into the Search box in Settings", { app: "Settings", label: "Search box", text: "other", operation: "type" });
  check("typing text not in the request is rejected", !typeUngrounded);
  const scrollOk = validateInteraction("Scroll down in Settings", { app: "Settings", label: "", direction: "down", amount: 3, operation: "scroll" });
  check("safe scroll request is accepted", scrollOk);
  const scrollBad = validateInteraction("Scroll sideways in Settings", { app: "Settings", label: "", direction: "sideways", operation: "scroll" });
  check("invalid scroll direction is rejected", !scrollBad);
  const scrollHuge = validateInteraction("Scroll down in Settings", { app: "Settings", label: "", direction: "down", amount: 99, operation: "scroll" });
  check("oversized scroll amount is rejected", !scrollHuge);

  console.log("\n7. Ambiguity stays ambiguous");
  const dup = matchControlLabel([el("Save", "MenuItem"), el("Save", "MenuItem")], "Save menu item", "locate");
  check("two exact matches are both returned so the router asks", dup.matches.length === 2);
  const dupClick = matchControlLabel([el("Seven", "Button"), el("Seven", "Button")], "Seven button", "click");
  check("two click matches stay ambiguous", dupClick.matches.length === 2);

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
