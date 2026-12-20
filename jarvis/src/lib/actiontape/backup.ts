// Backup copies for actions that would otherwise be irreversible (file delete).
// A delete copies the item here first, then removes the original. Undo copies
// the backup back and removes it.

import crypto from "crypto";
import fs from "fs/promises";
import path from "path";

export function backupsRoot(): string {
  return path.join(process.cwd(), "scratch", "tape-backups");
}

/** Copy an item (file or folder) into a fresh backup folder. Returns the copy's path. */
export async function backupItem(originalPath: string): Promise<string> {
  const folder = path.join(
    backupsRoot(),
    `bk_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`
  );
  const dest = path.join(folder, path.basename(originalPath));
  await fs.mkdir(folder, { recursive: true });
  await fs.cp(originalPath, dest, { recursive: true });
  return dest;
}
