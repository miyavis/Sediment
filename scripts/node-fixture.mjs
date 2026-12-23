// File-backed stdio avoids named pipes on Windows hosts with restricted IPC.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function fixture(input = "") {
  const dir = mkdtempSync(join(tmpdir(), "sediment-test-"));
  const paths = ["stdin", "stdout", "stderr"].map(name => join(dir, name));
  const stdio = [];
  const clean = () => {
    for (const fd of stdio) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    writeFileSync(paths[0], input);
    paths.forEach((file, i) => stdio.push(openSync(file, i ? "w" : "r")));
    const result = status => ({ status, stdout: readFileSync(paths[1], "utf8"), stderr: readFileSync(paths[2], "utf8") });
    return { stdio, result, clean };
  } catch (error) {
    clean();
    throw error;
  }
}

export function runNodeSync(args, { input = "", cwd = process.cwd(), timeout = 15000 } = {}) {
  const io = fixture(input);
  try {
    const proc = spawnSync(process.execPath, args, { stdio: io.stdio, cwd, timeout, windowsHide: true });
    if (proc.error) throw proc.error;
    return io.result(proc.status);
  } finally {
    io.clean();
  }
}

export async function runBridge(script, input, env, timeout = 60000) {
  const io = fixture(input);
  try {
    const child = spawn(process.execPath, [script], {
      stdio: io.stdio, env, timeout, killSignal: "SIGKILL", windowsHide: true,
    });
    const status = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => signal ? reject(new Error("Bridge stopped: " + signal)) : resolve(code));
    });
    return io.result(status);
  } finally {
    io.clean();
  }
}
