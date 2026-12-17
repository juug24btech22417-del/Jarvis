// Semantic Workflow Learning for JARVIS Synapse.
//
// Extends Record & Replay into parameterized, reviewable, semantic workflows
// (variable inputs, dynamic UIA targets, preconditions, expected outcomes).

import fs from "fs/promises";
import path from "path";

export interface LearnedStep {
  action_type: string;
  target: string;
  /** Optional parameter placeholder e.g. "{{filename}}". */
  argTemplate?: Record<string, string>;
  precondition?: string;
  expectedOutcome?: string;
}

export interface LearnedWorkflow {
  id: string;
  name: string;
  description: string;
  app: string;
  parameters: string[];
  steps: LearnedStep[];
  approved: boolean;
  runs: number;
  successes: number;
  createdAt: number;
}

const WORKFLOW_FILE = path.join(process.cwd(), ".jarvis", "synapse-workflows.json");

async function loadAll(): Promise<LearnedWorkflow[]> {
  try {
    const raw = await fs.readFile(WORKFLOW_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveAll(list: LearnedWorkflow[]): Promise<void> {
  await fs.mkdir(path.dirname(WORKFLOW_FILE), { recursive: true });
  await fs.writeFile(WORKFLOW_FILE, JSON.stringify(list, null, 2), "utf8");
}

export async function saveLearnedWorkflow(
  wf: Omit<LearnedWorkflow, "id" | "runs" | "successes" | "createdAt">
): Promise<LearnedWorkflow> {
  const list = await loadAll();
  const entry: LearnedWorkflow = {
    ...wf,
    id: `wf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    runs: 0,
    successes: 0,
    createdAt: Date.now(),
  };
  list.push(entry);
  await saveAll(list).catch(() => {});
  return entry;
}

export async function listLearnedWorkflows(): Promise<LearnedWorkflow[]> {
  return loadAll();
}

export async function approveLearnedWorkflow(id: string, approved: boolean): Promise<boolean> {
  const list = await loadAll();
  const hit = list.find((w) => w.id === id);
  if (!hit) return false;
  hit.approved = approved;
  await saveAll(list).catch(() => {});
  return true;
}

export async function deleteLearnedWorkflow(id: string): Promise<boolean> {
  const list = await loadAll();
  const next = list.filter((w) => w.id !== id);
  if (next.length === list.length) return false;
  await saveAll(next).catch(() => {});
  return true;
}

export async function findMatchingWorkflow(goal: string, app?: string): Promise<LearnedWorkflow | null> {
  const list = await loadAll();
  const g = goal.toLowerCase();
  return (
    list.find(
      (w) =>
        w.approved &&
        (!app || w.app.toLowerCase() === app.toLowerCase()) &&
        (g.includes(w.name.toLowerCase()) ||
          w.description.toLowerCase().split(/\s+/).some((tok) => tok.length > 4 && g.includes(tok)))
    ) ?? null
  );
}
