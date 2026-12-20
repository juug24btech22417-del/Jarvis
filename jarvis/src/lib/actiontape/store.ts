// Persistence for the action tape. Backed by the Prisma TapeEntry table.
//
// Every function here is best-effort: a tape failure must never break the
// action that was already performed. Callers can ignore the return value.

import crypto from "crypto";
import { prisma } from "../db/queries";
import {
  pruneTape,
  type TapeActionKind,
  type TapeEntry,
  type TapeStatus,
  type UndoExecutorId,
} from "./tape";

export interface NewTapeEntry {
  kind: TapeActionKind;
  label: string;
  target?: string;
  undo?: { executor: UndoExecutorId; payload: Record<string, unknown> } | null;
  source?: string;
  meta?: Record<string, unknown>;
  at?: number;
}

const TAPE_CAP = 500;

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Convert a Prisma row into the plain tape entry used by the pure module. */
export function rowToEntry(row: {
  id: string;
  kind: string;
  label: string;
  target: string | null;
  undoJson: string | null;
  status: string;
  source: string;
  at: Date;
  undoneAt: Date | null;
  metaJson: string | null;
}): TapeEntry {
  const undo = parseJson<{ executor: UndoExecutorId; payload: Record<string, unknown> } | null>(
    row.undoJson,
    null
  );
  const meta = parseJson<Record<string, unknown> | undefined>(row.metaJson, undefined);
  return {
    id: row.id,
    kind: row.kind as TapeActionKind,
    label: row.label,
    target: row.target ?? undefined,
    undo: undo && undo.executor ? undo : undefined,
    status: row.status as TapeStatus,
    source: row.source,
    at: row.at.getTime(),
    undoneAt: row.undoneAt ? row.undoneAt.getTime() : undefined,
    meta,
  };
}

function entryToCreate(input: NewTapeEntry) {
  const at = new Date(input.at ?? Date.now());
  const id = `tp_${at.getTime().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  return {
    id,
    kind: input.kind,
    label: input.label.slice(0, 240),
    target: input.target ? input.target.slice(0, 600) : null,
    undoJson: input.undo ? JSON.stringify(input.undo) : null,
    status: "applied" as const,
    source: input.source ?? "assistant",
    at,
    metaJson: input.meta ? JSON.stringify(input.meta) : null,
  };
}

async function prune(max = TAPE_CAP): Promise<void> {
  const count = await prisma.tapeEntry.count();
  if (count <= max) return;
  const keep = await prisma.tapeEntry.findMany({
    orderBy: { at: "desc" },
    take: max,
    select: { id: true, at: true },
  });
  const keepIds = new Set(keep.map((k) => k.id));
  const all = await prisma.tapeEntry.findMany({ select: { id: true, at: true } });
  const drop = pruneTape(
    all.map((a) => ({ id: a.id, at: a.at.getTime() })),
    max
  );
  const dropIds = drop.map((d) => d.id).filter((id) => !keepIds.has(id));
  if (dropIds.length) {
    await prisma.tapeEntry.deleteMany({ where: { id: { in: dropIds } } });
  }
}

/** Record an executed action. Never throws. Returns null when storage failed. */
export async function appendEntry(input: NewTapeEntry): Promise<TapeEntry | null> {
  try {
    const data = entryToCreate(input);
    const row = await prisma.tapeEntry.create({ data });
    // Pruning is housekeeping and must not delay or fail the host action.
    void prune().catch(() => {});
    return rowToEntry(row);
  } catch {
    return null;
  }
}

/** List tape entries, newest first. Never throws. */
export async function listEntries(limit = TAPE_CAP): Promise<TapeEntry[]> {
  try {
    const rows = await prisma.tapeEntry.findMany({
      orderBy: { at: "desc" },
      take: Math.max(1, Math.min(TAPE_CAP, limit)),
    });
    return rows.map(rowToEntry);
  } catch {
    return [];
  }
}

/** Update status and merged metadata of one entry. Returns the entry or null. */
export async function updateEntry(
  id: string,
  patch: { status?: TapeStatus; undoneAt?: number | null; meta?: Record<string, unknown> }
): Promise<TapeEntry | null> {
  try {
    const existing = await prisma.tapeEntry.findUnique({ where: { id } });
    if (!existing) return null;
    const meta = {
      ...parseJson<Record<string, unknown>>(existing.metaJson, {}),
      ...(patch.meta ?? {}),
    };
    const row = await prisma.tapeEntry.update({
      where: { id },
      data: {
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.undoneAt !== undefined
          ? { undoneAt: patch.undoneAt === null ? null : new Date(patch.undoneAt) }
          : {}),
        ...(patch.meta ? { metaJson: JSON.stringify(meta) } : {}),
      },
    });
    return rowToEntry(row);
  } catch {
    return null;
  }
}
