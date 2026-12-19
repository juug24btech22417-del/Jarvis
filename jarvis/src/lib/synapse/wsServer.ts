// Localhost-only, token-authenticated WebSocket server for JARVIS Synapse.
// Connects the Electron Orb and desktop clients to the live Session bus
// with heartbeat, sequence replay, backpressure, and interruption support.

import { WebSocketServer, WebSocket } from "ws";
import {
  createLiveSession,
  emitSessionEvent,
  getLiveSession,
  interruptAndSteer,
  subscribeSession,
  triggerEmergencyStop,
} from "./session";
import { tryReflex } from "./reflex";
import { perceiveOnce } from "./perception";

const DEFAULT_PORT = Number(process.env.JARVIS_SYNAPSE_WS_PORT || 3099);

const g = globalThis as unknown as {
  __jarvisSynapseWss?: WebSocketServer;
  __jarvisSynapseWssPort?: number;
};

export interface WsServerInfo {
  running: boolean;
  port: number;
  url: string;
  clients: number;
}

export function startSynapseWsServer(port = DEFAULT_PORT): WsServerInfo {
  if (g.__jarvisSynapseWss) {
    return {
      running: true,
      port: g.__jarvisSynapseWssPort ?? port,
      url: `ws://127.0.0.1:${g.__jarvisSynapseWssPort ?? port}`,
      clients: g.__jarvisSynapseWss.clients.size,
    };
  }

  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  g.__jarvisSynapseWss = wss;
  g.__jarvisSynapseWssPort = port;

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.ping();
        } catch {
          // ignore
        }
      }
    }
  }, 15_000);
  heartbeat.unref?.();

  wss.on("connection", (ws, req) => {
    try {
      const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      const sessionId = url.searchParams.get("sessionId") || "orb_default";
      const token = url.searchParams.get("token") || "";
      const sinceSeq = Number(url.searchParams.get("sinceSeq") || 0);

      const existing = getLiveSession(sessionId);
      const origin=req.headers.origin;
      if (!existing || !token || existing.token!==token || (origin && !["http://127.0.0.1:"+(process.env.PORT||3000),"http://localhost:"+(process.env.PORT||3000)].includes(origin))) {
        ws.close(4001, "Invalid session token");
        return;
      }
      const session = existing;

      // Send handshake with session token for reconnects
      ws.send(
        JSON.stringify({
          type: "session.handshake",
          sessionId: session.sessionId,
          token: session.token,
          seq: session.seq,
        })
      );

      const unsub = subscribeSession(
        session.sessionId,
        (ev) => {
          if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 1_000_000) {
            ws.send(JSON.stringify(ev));
          }
        },
        sinceSeq
      );

      ws.on("message", async (raw) => {
        let msg: any;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        const kind = String(msg?.type || "");
        if (kind === "ping") {
          ws.send(JSON.stringify({ type: "pong", at: Date.now() }));
        } else if (kind === "emergency_stop") {
          const stopped = triggerEmergencyStop(session.sessionId);
          ws.send(JSON.stringify({ type: "emergency_stop.ack", stopped }));
        } else if (kind === "interrupt" && typeof msg.text === "string") {
          const res = interruptAndSteer(session.sessionId, msg.text, {
            cancelActive: msg.cancelActive ?? true,
          });
          ws.send(JSON.stringify({ type: "interrupt.ack", ...res }));
        } else if (kind === "reflex" && typeof msg.text === "string") {
          const res = await tryReflex(msg.text);
          ws.send(JSON.stringify({ type: "reflex.result", ...res }));
        } else if (kind === "perceive") {
          const sample = await perceiveOnce({ force: Boolean(msg.force), withUia: Boolean(msg.withUia) });
          emitSessionEvent(session.sessionId, "world.updated", {
            changed: sample.changed,
            diffScore: sample.diffScore,
            elementsCount: sample.elements?.length ?? 0,
          });
        }
      });

      ws.on("close", () => {
        unsub();
      });
    } catch {
      ws.close(1011, "Connection setup failed");
    }
  });

  wss.on("close", () => {
    clearInterval(heartbeat);
    g.__jarvisSynapseWss = undefined;
  });

  return {
    running: true,
    port,
    url: `ws://127.0.0.1:${port}`,
    clients: wss.clients.size,
  };
}

export function stopSynapseWsServer(): void {
  if (g.__jarvisSynapseWss) {
    g.__jarvisSynapseWss.close();
    g.__jarvisSynapseWss = undefined;
  }
}

export function getSynapseWsInfo(): WsServerInfo {
  const port = g.__jarvisSynapseWssPort ?? DEFAULT_PORT;
  return {
    running: Boolean(g.__jarvisSynapseWss),
    port,
    url: `ws://127.0.0.1:${port}`,
    clients: g.__jarvisSynapseWss?.clients.size ?? 0,
  };
}
