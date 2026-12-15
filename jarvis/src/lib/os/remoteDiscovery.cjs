// Discovery never carries a bearer token or creates a pairing. Only answer a
// fresh challenge signed by one of the currently paired remote clients.
const { createHmac, timingSafeEqual } = require("node:crypto");
const dgram = require("node:dgram");
const os = require("node:os");

function sign(key, message) {
  return createHmac("sha256", key).update(message).digest("hex");
}

function responder(devices, port) {
  function authenticate(query) {
    const match = /^JARVIS1:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(query);
    if (!match) return;
    const [, nonce, proof] = match;
    for (const [key, device] of devices) {
      if (device.scope !== "remote") continue;
      const expected = sign(key, "find:" + nonce);
      if (timingSafeEqual(Buffer.from(expected), Buffer.from(proof))) {
        return ip => sign(key, `found:${nonce}:${ip}:${port}`);
      }
    }
  }

  function http(req, res) {
    const answer = authenticate(req.get("X-Jarvis-Discovery") || "");
    if (!answer) return res.sendStatus(403);
    const vpn = Object.entries(os.networkInterfaces()).filter(([name]) => /tailscale/i.test(name))
      .flatMap(([, nics]) => nics || []).find(nic => nic.family === "IPv4" &&
        /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(nic.address));
    if (vpn) res.set("X-Jarvis-VPN", vpn.address + "/" + answer(vpn.address));
    res.type("text/plain").send(answer(req.socket.localAddress.replace(/^::ffff:/, "")));
  }

  function listen(server) {
    const udp = dgram.createSocket("udp4");
    udp.on("error", err => console.warn("[Jarvis] LAN discovery:", err.code));
    udp.on("message", (packet, sender) => {
      if (packet.length !== 105) return;
      const answer = authenticate(packet.toString("utf8"));
      if (!answer) return;
      // Bind the proof to an address actually owned by this laptop. The
      // phone checks it against the packet source, including on multi-NIC PCs.
      for (const list of Object.values(os.networkInterfaces())) {
        for (const nic of list || []) {
          if (nic.family !== "IPv4" || nic.internal) continue;
          const mask = nic.netmask.split(".").map(Number);
          const peer = sender.address.split(".").map(Number);
          if (!nic.address.split(".").every((v, i) => (v & mask[i]) === (peer[i] & mask[i]))) continue;
          udp.send(answer(nic.address), sender.port, sender.address, () => {});
        }
      }
    });
    udp.bind(port, "0.0.0.0");
    udp.unref();
    server.once("close", () => { try { udp.close(); } catch {} });
  }
  return { http, listen };
}

module.exports = { responder };
