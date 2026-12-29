/**
 * Deterministic local routing for drawing, document creation and project
 * creation. These paths must not depend on a remote model being available.
 */
import assert from "node:assert/strict";
import { parse } from "../src/lib/synapse/unifiedRouter";

let pass = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (!ok) throw new Error(`FAIL: ${name} ${JSON.stringify(detail)}`);
  pass += 1;
  console.log(`  \u2713 ${name}`);
}

const one = (prompt: string) => {
  const steps = parse(prompt);
  assert.ok(steps && steps.length === 1, `expected one step for: ${prompt}`);
  return steps[0];
};

check("compound Paint prompt routes directly to sketch", (() => {
  const step = one("Open Paint, draw a house and colour it yellow.");
  const input = JSON.parse(step.input);
  return step.tool === "sketch" && input.objective === "draw a house" && input.color === "yellow";
})());

check("draw-in-Paint prompt extracts colour without app_open", (() => {
  const step = one("Draw a house in Paint and colour it yellow.");
  const input = JSON.parse(step.input);
  return step.tool === "sketch" && input.objective.toLowerCase() === "draw a house" && input.color === "yellow";
})());

check("follow-up colour still maps to paint_fill", (() => {
  const step = one("colour it yellow");
  return step.tool === "paint_fill" && step.input === "yellow";
})());

check("Word document objective routes to document_create", (() => {
  const step = one("Open Word and create a short document explaining how artificial intelligence works.");
  const input = JSON.parse(step.input);
  return step.tool === "document_create" && input.app === "word"
    && input.title === "How Artificial Intelligence Works"
    && /^create a short document/i.test(input.objective);
})());

check("document without named editor also routes locally", (() => {
  const step = one("Create a short report about solar energy.");
  const input = JSON.parse(step.input);
  return step.tool === "document_create" && input.app === "word"
    && input.title === "Solar Energy" && /solar energy/i.test(input.objective);
})());

check("Python project objective routes to project_create", (() => {
  const step = one("Open VS Code and create a Python program that checks whether a number is prime, in a new temporary project.");
  const input = JSON.parse(step.input);
  return step.tool === "project_create" && input.app === "code" && input.language === "python"
    && /Python program/i.test(input.objective);
})());

check("JavaScript project routes without a named editor", (() => {
  const step = one("Create a JavaScript project that reverses a string.");
  const input = JSON.parse(step.input);
  return step.tool === "project_create" && input.app === undefined && input.language === "javascript";
})());

check("unsafe or mixed requests are not routed locally", (() => {
  return parse("do not draw a house") === null
    && parse("delete and create a document") === null
    && parse("create a document and send it by email") === null
    && parse("write a Python report about AI") === null;
})());

console.log(`\nLocal routing: ${pass} passed.`);
