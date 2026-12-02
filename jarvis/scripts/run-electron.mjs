#!/usr/bin/env node
import { spawn } from "node:child_process";
import electronPath from "electron";

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const args = process.argv.slice(2);
const child = spawn(electronPath, args, {
  stdio: "inherit",
  windowsHide: false,
  env
});

child.on("close", (code) => {
  process.exit(code ?? 0);
});
