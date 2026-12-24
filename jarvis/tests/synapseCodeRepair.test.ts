// Local coding repair test: no paid model, no network, temp workspace only.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { repairProject, authorizeWorkspace, isCodingRepairRequest, projectPathFromPrompt } from "../src/lib/synapse/codeRepair";

async function main() {
  process.env.OPENROUTER_API_KEY = "";
  const root = path.join(os.homedir(), "JarvisAcceptance", "unit-code-" + Date.now());
  await fs.mkdir(root, { recursive: true });
  try {
    await fs.writeFile(path.join(root, "math.js"), "function add(a, b) { return a - b; }\nmodule.exports = { add };\n");
    await fs.writeFile(path.join(root, "test.js"), "const assert = require('assert');\nconst { add } = require('./math');\nassert.strictEqual(add(2, 3), 5);\nconsole.log('ALL TESTS PASSED');\n");
    const prompt = "Inspect " + root + " and repair the failing test, then run the test to verify.";
    assert.equal(isCodingRepairRequest(prompt), true);
    assert.equal(projectPathFromPrompt(prompt), root);
    await assert.rejects(() => authorizeWorkspace("C:\\Windows"));
    const out = await repairProject({ project: root, objective: prompt, signal: new AbortController().signal });
    assert.ok(/tests pass|passed/i.test(out), out);
    const fixed = await fs.readFile(path.join(root, "math.js"), "utf8");
    assert.ok(fixed.includes("a + b"), fixed);
    console.log("synapseCodeRepair tests passed");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
