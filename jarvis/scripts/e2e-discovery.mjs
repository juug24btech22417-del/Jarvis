// No real pairing, device or firewall changes. Bind only synthetic credentials.
import assert from "node:assert/strict";
import { randomBytes, createHmac } from "node:crypto";
import { once } from "node:events";
import dgram from "node:dgram";
import http from "node:http";
import os from "node:os";
import express from "express";
import discovery from "../src/lib/os/remoteDiscovery.cjs";

const key = randomBytes(32).toString("hex");
const devices = new Map([[key, {scope:"remote"}]]);
const sign = message => createHmac("sha256", key).update(message).digest("hex");
const nonce = randomBytes(16).toString("hex");
const query = "JARVIS1:" + nonce + ":" + sign("find:" + nonce);
const app = express();
const server = http.createServer(app).listen(0, "127.0.0.1");
await once(server, "listening");
const { port } = server.address();
const responder = discovery.responder(devices, port);
app.get("/api/discovery", responder.http);
responder.listen(server);
const request = header => fetch("http://127.0.0.1:" + port + "/api/discovery", {
  headers: {"X-Jarvis-Discovery":header}, signal:AbortSignal.timeout(3000),
});
const socket = dgram.createSocket("udp4");
try {
  assert.equal((await request("malformed")).status, 403);
  assert.equal((await request(query.replace(nonce, "0".repeat(32)))).status, 403);
  const proof = await (await request(query)).text();
  assert.equal(proof, sign("found:" + nonce + ":127.0.0.1:" + port));
  assert.notEqual(proof, sign("found:" + nonce + ":127.0.0.2:" + port));
  const nic = Object.values(os.networkInterfaces()).flat().find(i => i.family === "IPv4" && !i.internal && !i.address.startsWith("169.254."));
  if (nic) {
    const response = once(socket, "message", {signal:AbortSignal.timeout(3000)});
    socket.send(query, port, nic.address);
    const [packet, sender] = await response;
    assert.equal(sender.port, port);
    assert.equal(packet.toString(), sign("found:" + nonce + ":" + sender.address + ":" + port));
    console.log("PASS signed LAN response");
  } else console.log("SKIP UDP without a LAN adapter");
  devices.get(key).scope = "beam";
  assert.equal((await request(query)).status, 403);
  devices.clear();
  assert.equal((await request(query)).status, 403);
  console.log("PASS paired address, changed address, invalid request, scope and revocation");
} finally {
  socket.close();
  server.close();
}
