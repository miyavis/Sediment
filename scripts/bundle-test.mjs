import { build } from "esbuild";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

// The esbuild service uses IPC pipes. For Windows runners without pipe access,
// invoke the matching native CLI directly, with inherited output descriptors.
export async function bundleTest(entry, outfile) {
  try {
    await build({ entryPoints: [entry], outfile, bundle: true, platform: "node",
      format: "cjs", target: "node18", external: ["obsidian"], logLevel: "warning" });
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    const exe = createRequire(import.meta.url).resolve("@esbuild/win32-" + process.arch + "/esbuild.exe");
    const result = spawnSync(exe, [entry, "--outfile=" + outfile, "--bundle", "--platform=node",
      "--format=cjs", "--target=node18", "--external:obsidian", "--log-level=warning"],
      { windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("Test bundle failed: " + result.status);
  }
}
