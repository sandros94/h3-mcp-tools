/** Run `pnpm test:conformance` after `pnpm build`. Find each scenario's checks in reports/conformance/. */
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import conformance from "@modelcontextprotocol/conformance/package.json" with { type: "json" };
import { H3, toNodeHandler } from "h3";
import { defineMCPHandler } from "h3-mcp-tools";

import { fixture } from "./fixture.ts";

await using server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw new Error("Expected a TCP listener");

// A client can supply matching Host and Origin headers. Trust only the bound origin.
const origin = `http://${address.address}:${address.port}`;
const handler = defineMCPHandler({ ...fixture, allowedOrigins: origin });
server.on("request", toNodeHandler(new H3().all("/mcp", handler)));

const cli = new URL(
  conformance.bin.conformance,
  import.meta.resolve("@modelcontextprotocol/conformance/package.json"),
);
const runner = fork(cli, [
  "server",
  "--url",
  `${origin}/mcp`,
  "--spec-version",
  "2026-07-28",
  "--expected-failures",
  fileURLToPath(new URL("./deprecated.yaml", import.meta.url)),
  "--output-dir",
  "reports/conformance",
]);
const [code] = await once(runner, "exit");
process.exitCode = code ?? 1;
