// Persistent warm Windows helper client (UIA + Capture + OCR + Clipboard).
//
// Keeps a single STA PowerShell process (`scripts/win-helper.ps1`) warm across
// calls, communicating over newline-delimited JSON on stdin/stdout.
// Features:
//   - Lazy initialization on first call
//   - Serialized request queue (one STA worker) with bounded timeouts
//   - Automatic restart if the helper crashes or closes
//   - Graceful shutdown hook

import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import path from "path";
import readline from "readline";

const IS_WINDOWS = process.platform === "win32";

interface PendingRequest {
  resolve: (val: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class WinHelperClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private pending = new Map<string, PendingRequest>();
  private seq = 0;
  private queue: Promise<unknown> = Promise.resolve();

  private ensureStarted(): Promise<void> {
    if (!IS_WINDOWS) return Promise.reject(new Error("Windows helper is only supported on win32"));
    if (this.child && !this.child.killed && this.readyPromise) return this.readyPromise;

    this.readyPromise = new Promise<void>((resolve, reject) => {
      const script = path.join(process.cwd(), "scripts", "win-helper.ps1");
      const child = spawn(
        "powershell",
        ["-Sta", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
        { windowsHide: true }
      );
      child.unref();
      (child.stdout as any)?.unref?.();
      (child.stderr as any)?.unref?.();
      (child.stdin as any)?.unref?.();
      this.child = child;

      let settled = false;
      const bootTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.kill();
          reject(new Error("win-helper startup timed out"));
        }
      }, 15_000);

      const rl = readline.createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: any;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (!settled && msg?.ready) {
          settled = true;
          clearTimeout(bootTimer);
          resolve();
          return;
        }
        if (msg?.id && this.pending.has(String(msg.id))) {
          const req = this.pending.get(String(msg.id))!;
          this.pending.delete(String(msg.id));
          clearTimeout(req.timer);
          req.resolve(msg);
        }
      });

      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(bootTimer);
          reject(err);
        }
        this.cleanup(err.message);
      });

      child.on("close", () => {
        if (!settled) {
          settled = true;
          clearTimeout(bootTimer);
          reject(new Error("win-helper exited during startup"));
        }
        this.cleanup("win-helper exited");
      });
    });

    return this.readyPromise;
  }

  private cleanup(reason: string): void {
    this.child = null;
    this.readyPromise = null;
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  public kill(): void {
    if (this.child && !this.child.killed) {
      try {
        this.child.stdin.write(JSON.stringify({ id: "quit", op: "quit" }) + "\n");
      } catch {
        // ignore
      }
      try {
        this.child.kill();
      } catch {
        // ignore
      }
    }
    this.cleanup("win-helper killed");
  }

  public request<T = any>(
    op: string,
    params: Record<string, unknown> = {},
    timeoutMs = 12_000, signal?: AbortSignal
  ): Promise<T> {
    const run = async (): Promise<T> => {
      signal?.throwIfAborted();
      await this.ensureStarted();
      signal?.throwIfAborted();
      if (!this.child || this.child.killed) {
        throw new Error("win-helper not running");
      }
      const id = `r_${++this.seq}`;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          this.kill();
          reject(new Error(`win-helper ${op} timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        this.pending.set(id, { resolve, reject, timer });
        try {
          this.child!.stdin.write(JSON.stringify({ id, op, ...params }) + "\n");
        } catch (err: any) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    // Serialize on the helper's STA thread
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}

const g = globalThis as unknown as { __jarvisWinHelper?: WinHelperClient };
export function getWinHelper(): WinHelperClient {
  if (!g.__jarvisWinHelper) {
    g.__jarvisWinHelper = new WinHelperClient();
    process.once("exit", () => {
      g.__jarvisWinHelper?.kill();
    });
  }
  return g.__jarvisWinHelper;
}

export async function pingWinHelper(): Promise<boolean> {
  try {
    const res = await getWinHelper().request<{ ok?: boolean; pong?: boolean }>("ping", {}, 5000);
    return Boolean(res?.ok && res?.pong);
  } catch {
    return false;
  }
}
