// Stream guard for streamed planner output.
//
// Adapted from Freefall's `src/freefall/brain/stream_guard.py`
// (MIT License, Copyright (c) 2026 Freefall contributors).
// Upstream repository: https://github.com/walidboulanouar/freefall
// Upstream commit: 98c9b94ebe03bff926fb18f60092273ea39835f6
//
// A planner's reply reaches the executor as text chunks. Transports can hand
// over the same text twice: a chunk delivered again, chunks out of order, a
// reconnect or a retried turn that starts the reply over. `StreamGuard` turns
// positional deltas back into the reply text, in order and once:
//
// - a chunk already seen (same offset, same text) is dropped;
// - a chunk ahead of a gap waits until the gap is filled;
// - a new attempt passes only the text beyond what already ran, after checking
//   that it starts with that text. A new attempt that disagrees with lines that
//   already ran is a different plan: the guard sets `diverged` and the caller
//   stops the turn instead of running half of two plans.
//
// Plain string chunks carry no position and pass through unchanged, exactly as
// in Freefall: the model may repeat a line on purpose (for example two scrolls).

export interface StreamDelta {
  text: string;
  offset: number;
  attempt?: number;
}

export type StreamChunk = string | StreamDelta;

const MAX_PENDING = 256; // chunks waiting for a gap; beyond this the stream is broken

export class StreamGuard {
  /** What was passed on: the reply as the parser sees it. */
  text = "";
  attempt = 0;
  repeats = 0;
  reordered = 0;
  restarts = 0;
  /** Why the stream cannot be trusted, or null. */
  diverged: string | null = null;

  private got = "";
  private pending = new Map<number, string>();

  /** Chunks still waiting for a gap that was never filled. */
  get missing(): number {
    return this.pending.size;
  }

  /** Return the new text to pass on ("" when the chunk adds nothing yet). */
  feed(chunk: StreamChunk): string {
    if (this.diverged !== null) return "";
    if (typeof chunk === "string") {
      this.got += chunk;
      return this.emit();
    }
    const attempt = chunk.attempt ?? 0;
    const s = chunk.text;
    if (attempt < this.attempt) {
      this.repeats += 1; // a late chunk from an attempt that was replaced
      return "";
    }
    if (attempt > this.attempt) {
      this.attempt = attempt;
      this.restarts += 1;
      this.got = "";
      this.pending.clear();
    }
    const o = chunk.offset;
    if (!Number.isInteger(o) || o < 0) return this.stop("a chunk with a negative offset");
    const end = o + s.length;
    const have = this.got.length;
    if (end <= have) {
      if (this.got.slice(o, end) !== s) {
        return this.stop("the same part of the reply arrived with different text");
      }
      this.repeats += 1;
      return "";
    }
    if (o > have) {
      const existing = this.pending.get(o);
      if (existing !== undefined && existing !== s) {
        return this.stop("the same part of the reply arrived with different text");
      }
      if (existing !== undefined) {
        this.repeats += 1;
        return "";
      }
      if (this.pending.size >= MAX_PENDING) return this.stop("too many chunks out of order");
      this.pending.set(o, s);
      this.reordered += 1;
      return "";
    }
    if (this.got.slice(o) !== s.slice(0, have - o)) {
      return this.stop("the same part of the reply arrived with different text");
    }
    this.got += s.slice(have - o);
    this.drain();
    return this.emit();
  }

  private drain(): void {
    while (this.pending.size) {
      const have = this.got.length;
      const ready = [...this.pending.keys()].filter((o) => o <= have).sort((a, b) => a - b);
      if (!ready.length) return;
      for (const o of ready) {
        const s = this.pending.get(o) ?? "";
        this.pending.delete(o);
        if (o + s.length <= this.got.length) {
          if (this.got.slice(o, o + s.length) !== s) {
            this.stop("the same part of the reply arrived with different text");
            return;
          }
          continue;
        }
        if (this.got.slice(o) !== s.slice(0, this.got.length - o)) {
          this.stop("the same part of the reply arrived with different text");
          return;
        }
        this.got += s.slice(this.got.length - o);
      }
    }
  }

  private emit(): string {
    if (this.diverged !== null) return "";
    const n = this.text.length;
    if (this.got.length <= n) {
      if (this.text.slice(0, this.got.length) !== this.got) {
        return this.stop("the model started its reply over with different lines");
      }
      return "";
    }
    if (this.got.slice(0, n) !== this.text) {
      return this.stop("the model started its reply over with different lines");
    }
    const next = this.got.slice(n);
    this.text = this.got;
    return next;
  }

  private stop(why: string): string {
    this.diverged = why;
    this.pending.clear();
    return "";
  }
}
