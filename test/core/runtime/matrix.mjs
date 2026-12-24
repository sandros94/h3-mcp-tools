/* Run `pnpm test:runtimes` to build and exercise the Fetch endpoint in four runtimes.
 * Node, Bun and Deno load the package directly. Only workerd needs a worker bundle.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

import { Miniflare } from "miniflare";
import { join } from "pathe";
import { build } from "rolldown";

const entry = join(import.meta.dirname, "run.mjs");
for (const [name, run] of Object.entries({
  node: () => execute(process.execPath, ["--disallow-code-generation-from-strings", entry]),
  bun: () => execute(binary("bun"), [entry]),
  deno: () =>
    execute(binary("deno"), [
      "run",
      "--no-lock",
      "--node-modules-dir=manual",
      "--allow-read",
      "--allow-env",
      entry,
    ]),
  workerd: worker,
})) {
  try {
    console.log(`${name}: ${await run()}`);
  } catch (error) {
    console.error(`${name}:`, error);
    process.exitCode = 1;
  }
}

function binary(name) {
  const path = join(homedir(), `.${name}`, "bin", name);
  return existsSync(path) ? path : name;
}

function execute(command, args) {
  return execFileSync(command, args, { encoding: "utf8", timeout: 30000 }).trim();
}

async function worker() {
  const {
    output: [chunk],
  } = await build({
    input: join(import.meta.dirname, "suite.mjs"),
    platform: "browser",
    resolve: { conditionNames: ["workerd", "worker", "browser", "import", "default"] },
    output: { format: "esm" },
    write: false,
  });
  const runtime = new Miniflare({
    modules: true,
    script: chunk.code,
    compatibilityDate: "2026-07-30",
  });
  const deadline = Promise.withResolvers();
  const timer = setTimeout(() => deadline.reject(new Error("Worker timed out")), 30000);
  try {
    const response = await Promise.race([
      runtime.dispatchFetch("https://example.test/"),
      deadline.promise,
    ]);
    const message = await Promise.race([response.text(), deadline.promise]);
    if (!response.ok) throw new Error(message);
    return message;
  } finally {
    clearTimeout(timer);
    await runtime.dispose();
  }
}
