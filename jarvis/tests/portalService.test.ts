import assert from "node:assert/strict";
import http from "node:http";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const express = require("express");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const portalModule = require("../src/lib/os/portalService.cjs");

async function run() {
  // 1. Unit parser tests
  const devs = portalModule.parseAdbDevices(
    "List of devices attached\nRZCXB0LKVYJ\tdevice product:e3qxins model:SM_S928B device:e3q transport_id:1\n100.87.247.71:5555\tdevice model:SM_S928B\n"
  );
  assert.equal(devs.length, 2);
  assert.equal(devs[0].transport, "usb");
  assert.equal(devs[0].model, "SM S928B");
  assert.equal(devs[1].transport, "tailscale");

  const batt = portalModule.parseBattery("  AC powered: false\n  USB powered: true\n  level: 84\n  status: 2\n");
  assert.equal(batt.level, 84);
  assert.equal(batt.charging, true);
  assert.equal(batt.source, "usb");

  assert.equal(portalModule.parseResolution("Physical size: 1440x3120\nOverride size: 1080x2340"), "1080x2340");

  // 2. Express route validation tests
  const app = express();
  app.use(express.json());
  const portal = portalModule.mount(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    const status = await (await fetch(`${base}/api/portal/status`)).json();
    assert.equal(status.success, true);
    assert.equal(typeof status.running, "boolean");

    const badWireless = await fetch(`${base}/api/portal/wireless`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: "bad; rm -rf /" }),
    });
    assert.equal(badWireless.status, 400, "Injection attempt must be rejected with 400");

    const badAction = await fetch(`${base}/api/portal/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "shell_exec" }),
    });
    assert.equal(badAction.status, 400, "Unsupported action must be rejected with 400");

    const stopRes = await (await fetch(`${base}/api/portal/stop`, { method: "POST" })).json();
    assert.equal(stopRes.success, true);

    console.log("PASS: portalService.test.ts (all assertions passed)");
  } finally {
    portal.closeAll();
    server.close();
  }
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
