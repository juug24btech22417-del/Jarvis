// Cross-Device Intelligence Bridge for JARVIS Synapse.
// Integrates existing phone/airHandoff/continuity modules into the shared WorldModel.

import { getWorldModel } from "./worldModel";

export interface HandoffResult {
  ok: boolean;
  targetDevice?: string;
  payloadSummary: string;
  detail: string;
}

export async function handoffToPhone(explicitText?: string): Promise<HandoffResult> {
  const wm = getWorldModel();
  const snap = wm.snapshot();
  const content =
    explicitText?.trim() ||
    snap.clipboardPreview?.value ||
    snap.activeWindow?.value ||
    "";

  if (!content) {
    return {
      ok: false,
      payloadSummary: "",
      detail: "No active content, clipboard item, or window context to send to your phone.",
    };
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const phoneApi = require("@/lib/os/phoneApi.cjs") as {
      getPairedDevices?: () => Array<{ id: string; name?: string }>;
      sendToDevice?: (id: string, payload: unknown) => Promise<boolean>;
    };
    const devices = phoneApi.getPairedDevices?.() ?? [];
    if (!devices.length) {
      return {
        ok: false,
        payloadSummary: content.slice(0, 80),
        detail: "No paired phone device is currently connected.",
      };
    }
    const dev = devices[0];
    if (phoneApi.sendToDevice) {
      await phoneApi.sendToDevice(dev.id, { type: "handoff", text: content });
    }
    return {
      ok: true,
      targetDevice: dev.name || dev.id,
      payloadSummary: content.slice(0, 80),
      detail: `Handed off to ${dev.name || dev.id}.`,
    };
  } catch (e: any) {
    return {
      ok: false,
      payloadSummary: content.slice(0, 80),
      detail: e?.message || "Phone handoff module unavailable.",
    };
  }
}
