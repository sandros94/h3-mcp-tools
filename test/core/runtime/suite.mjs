/* Portable in-process Fetch checks for `pnpm test:runtimes`. Keep the request and its
 * consumer in the same runtime so we can observe cancellation inside the handler.
 */
import {
  defineMCP,
  defineTool,
  elicitForm,
  inputRequired,
  resourceNotFound,
  withProgress,
} from "h3-mcp-tools";
import { skills } from "h3-mcp-tools/exts";
import { z } from "zod";

const version = "2026-07-28";
const prefix = "io.modelcontextprotocol/";
const url = "https://example.test/mcp";

export default {
  async fetch() {
    const stopped = Promise.withResolvers();
    const server = defineMCP({
      allowedHosts: ["example.test"],
      origin: { allow: ["https://client.test"] },
      subscriptions: {
        toolsListChanged: true,
        async *listen() {
          yield "toolsListChanged";
        },
      },
    })
      .tool(
        "double",
        defineTool({
          validate: { input: z.object({ n: z.number() }), output: z.object({ value: z.number() }) },
          handler: ({ arguments: { n } }) =>
            withProgress(async (progress) => {
              await progress?.({ progress: 1 });
              return { value: n * 2 };
            }),
        }),
      )
      .tool(
        "wait",
        defineTool({
          handler: ({ signal }) =>
            withProgress(async (progress) => {
              signal.addEventListener("abort", () => stopped.resolve(), { once: true });
              await progress({ progress: 1 });
              await stopped.promise;
            }),
        }),
      )
      .tool(
        "ask",
        defineTool({
          handler: ({ inputResponses }) =>
            inputResponses
              ? inputResponses.confirm.action
              : inputRequired({
                  inputRequests: {
                    confirm: elicitForm({
                      message: "Ready?",
                      properties: { ready: { type: "boolean" } },
                    }),
                  },
                }),
        }),
      )
      .resourceTemplate("repo://files/:name", {
        name: "File",
        handler: ({ params, uri }) =>
          params.name === "missing" ? resourceNotFound() : [{ uri, text: params.name }],
      })
      .register(skills({ greet: { description: "Greet someone", body: "Say hello." } }));

    function post(method, params = {}, { origin, progressToken, capabilities = {} } = {}) {
      const headers = {
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        "mcp-method": method,
        "mcp-protocol-version": version,
      };
      if (origin) headers.origin = origin;
      if (params.name || params.uri) headers["mcp-name"] = params.name ?? params.uri;
      const _meta = {
        [prefix + "protocolVersion"]: version,
        [prefix + "clientCapabilities"]: capabilities,
        progressToken,
      };
      return server.fetch(
        new Request(url, {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", method, id: 0, params: { ...params, _meta } }),
        }),
      );
    }

    let count = 0;
    function check(condition, name) {
      if (!condition) throw new Error(`Failed: ${name}`);
      count++;
    }

    const discover = await post("server/discover", {}, { origin: "https://client.test" });
    check((await discover.json()).result.supportedVersions.includes(version), "discovery");
    check(
      (await post("server/discover", {}, { origin: "https://example.test" })).status === 403,
      "origin",
    );
    const args = { name: "double", arguments: { n: 21 } };
    const invalid = await post("tools/call", { ...args, arguments: { n: "21" } });
    check((await invalid.json()).result.isError, "input validation");
    check(
      (await (await post("tools/call", args)).json()).result.structuredContent.value === 42,
      "JSON result",
    );
    const [update, reply] = await frames(await post("tools/call", args, { progressToken: 0 }));
    check(
      update.params.progressToken === 0 && reply.result.structuredContent.value === 42,
      "progress and final SSE reply",
    );
    const [ack, change, end] = await frames(
      await post("subscriptions/listen", { notifications: { toolsListChanged: true } }),
    );
    check(
      ack.method === "notifications/subscriptions/acknowledged" &&
        change.method === "notifications/tools/list_changed" &&
        end.id === 0,
      "subscriptions",
    );
    const form = { capabilities: { elicitation: { form: {} } } };
    const first = await post("tools/call", { name: "ask" }, form);
    check(
      (await first.json()).result.inputRequests.confirm.method === "elicitation/create",
      "elicitation",
    );
    const retry = await post(
      "tools/call",
      { name: "ask", inputResponses: { confirm: { action: "decline" } } },
      form,
    );
    check((await retry.json()).result.content[0].text === "decline", "retry");
    const read = await post("resources/read", { uri: "repo://files/caf%C3%A9" });
    check((await read.json()).result.contents[0].text === "café", "resource decoding");
    const missing = await post("resources/read", { uri: "repo://files/missing" });
    check((await missing.json()).error.data.uri === "repo://files/missing", "missing resource");
    const list = await post("skills/list");
    check(
      /^sha256:[a-f0-9]{64}$/.test((await list.json()).result.skills[0].resources[0].digest),
      "skill manifest",
    );
    const stream = await post("tools/call", { name: "wait" }, { progressToken: 1 });
    const reader = stream.body.getReader();
    check(!(await reader.read()).done, "first frame");
    const deadline = Promise.withResolvers();
    const timer = setTimeout(() => deadline.reject(new Error("Cancellation did not finish")), 3000);
    try {
      await Promise.race([Promise.all([reader.cancel(), stopped.promise]), deadline.promise]);
    } finally {
      clearTimeout(timer);
    }
    return new Response(`${count} checks passed, cancellation observed`);
  },
};

async function frames(response) {
  if (!response.headers.get("content-type")?.startsWith("text/event-stream"))
    throw new Error(await response.text());
  return (await response.text())
    .trim()
    .split(/\r?\n\r?\n/)
    .map((frame) => JSON.parse(frame.slice(6)));
}
