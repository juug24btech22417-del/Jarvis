import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Runtime build identity for the Orb diagnostic tag (directive section 27).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function git(args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd: process.cwd(),
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "";
  }
}

export async function GET() {
  const distDir = process.env.JARVIS_DIST_DIR || ".next";
  const buildId = readText(path.join(process.cwd(), distDir, "BUILD_ID"));
  const mode = buildId ? "production" : "development";
  const commit = process.env.JARVIS_BUILD_COMMIT || git(["rev-parse", "--short", "HEAD"]) || "unknown";
  const dirty = process.env.JARVIS_BUILD_COMMIT ? false : git(["status", "--porcelain"]) !== "";
  return NextResponse.json({
    mode,
    distDir,
    buildId: buildId || "dev",
    commit,
    dirty,
    at: Date.now(),
  });
}
