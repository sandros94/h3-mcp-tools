import { describe, expect, expectTypeOf, it } from "vitest";

import {
  defineMCP,
  defineResource,
  defineResourceTemplate,
  resourceNotFound,
} from "../../src/core/index.ts";
import { MCPProtocolError } from "../../src/core/protocol.ts";

const guide = defineResource({ name: "Guide", handler: ({ uri }) => [{ uri, text: "guide" }] });
const issue = defineResourceTemplate({
  name: "Issue",
  handler: ({ uri, params }) => [{ uri, text: params.id! }],
});
const version = "2026-07-28";
function post(method: string, params: Record<string, unknown> = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "accept": "application/json, text/event-stream",
    "mcp-method": method,
    "mcp-protocol-version": version,
  };
  if (method === "resources/read") headers["mcp-name"] = String(params.uri);
  return {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      id: 0,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  };
}

describe("defineResource", () => {
  it("resolves definition and mount bases without mutating reusable definitions", async () => {
    const scoped = defineResource({ ...guide, baseURI: "repo://definition/" });
    const left = defineMCP({
      resourceBaseURI: "repo://left/",
      resources: { guide, "other": scoped, "file:/example": scoped },
    });
    const right = defineMCP({
      resourceBaseURI: "repo://right/",
      resources: { guide, "file:///example": guide },
    });
    const root = defineMCP({ resourceBaseURI: "repo://root/docs/" })
      .mount("a", left)
      .mount("b", right)
      .resource("guide", guide);
    const uris = [
      "repo://left/guide",
      "repo://definition/other",
      "file:/example",
      "repo://right/guide",
      "file:///example",
      "repo://root/docs/guide",
    ];
    for (const uri of uris)
      expect(await root.readResource(uri)).toMatchObject({ contents: [{ uri, text: "guide" }] });
    const list = await root.request("/", post("resources/list"));
    expect(await list.json()).toMatchObject({
      result: { resources: uris.map((uri) => ({ uri, name: "Guide" })) },
    });
    expect(guide).not.toHaveProperty("uri");
    expect(() => defineMCP({ resources: { guide } }).freeze()).toThrow(/base/i);
    for (const uri of [
      "https:/issues/42",
      "https:///issues/42",
      "repo://host/a b",
      "repo://host/%GG",
      "repo://host/a[b]",
      "repo://host/?q=[]",
      "repo://host/a#b#c",
    ])
      expect(() => defineMCP().resource(uri, guide).freeze()).toThrow(/Invalid resource URI/);
  });

  it("keeps the first resolved identity and rejects a missing resource", async () => {
    const root = defineMCP({ resourceBaseURI: "repo://docs/" })
      .resource("guide", guide)
      .resource("repo://docs/guide", defineResource({ name: "Other", handler: () => [] }));
    expect(await root.readResource("repo://docs/guide")).toMatchObject({
      contents: [{ text: "guide" }],
    });

    const uri = "repo://docs/missing";
    const error = { code: -32602, data: { uri } };
    await expect(root.readResource(uri)).rejects.toMatchObject(error);
    const response = await root.request("/", post("resources/read", { uri }));
    expect(await response.json()).toMatchObject({ error });
  });
});

describe("defineResourceTemplate", () => {
  it("reports missing members like unmatched URIs and preserves empty successes", async () => {
    const file = defineResourceTemplate({
      name: "File",
      async handler({ params, uri }) {
        if (params.name === "blank") return [{ uri, text: "" }];
        if (params.name === "empty") return [];
        return resourceNotFound();
      },
    });
    const deleted = defineResource({ name: "Deleted", handler: async () => resourceNotFound() });
    const server = defineMCP()
      .resourceTemplate("repo://docs/files/:name", file)
      .resource("repo://docs/deleted", deleted);
    for (const uri of [
      "repo://docs/unknown",
      "repo://docs/files/missing%20file",
      "repo://docs/deleted",
    ]) {
      const error = { code: -32602, message: "Unknown resource", data: { uri } };
      const read = server.readResource(uri);
      await expect(read).rejects.toBeInstanceOf(MCPProtocolError);
      await expect(read).rejects.toMatchObject(error);
      const response = await server.request("/", post("resources/read", { uri }));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ error });
    }
    const blank = "repo://docs/files/blank";
    await expect(server.readResource(blank)).resolves.toMatchObject({
      contents: [{ uri: blank, text: "" }],
    });
    await expect(server.readResource("repo://docs/files/empty")).resolves.toMatchObject({
      contents: [],
    });
  });

  it("uses the same variables for discovery, completion, middleware and reads", async () => {
    const root = defineMCP({ resourceBaseURI: "repo://host/:scope/" }).resourceTemplate(
      "orgs/:org/files/{name}.json?rev={rev}",
      {
        name: "File",
        complete({ argument, context }) {
          expectTypeOf(argument.name).toEqualTypeOf<"org" | "name" | "rev">();
          return { values: [context?.arguments?.org + argument.value] };
        },
        middleware: [
          ({ params }) => {
            expectTypeOf(params.rev).toEqualTypeOf<string>();
            expect(params.rev).toBe("2");
          },
        ],
        handler({ params, uri }) {
          expectTypeOf(params.name).toEqualTypeOf<string>();
          // @ts-expect-error The literal base does not declare a variable.
          expect(params.scope).toBeUndefined();
          return [{ uri, text: JSON.stringify(params) }];
        },
      },
    );
    const uriTemplate = "repo://host/:scope/orgs/{org}/files/{name}.json?rev={rev}";
    const list = await root.request("/", post("resources/templates/list"));
    expect(await list.json()).toMatchObject({ result: { resourceTemplates: [{ uriTemplate }] } });
    const complete = await root.request(
      "/",
      post("completion/complete", {
        ref: { type: "ref/resource", uri: uriTemplate },
        argument: { name: "name", value: "-a" },
        context: { arguments: { org: "acme" } },
      }),
    );
    expect(await complete.json()).toMatchObject({ result: { completion: { values: ["acme-a"] } } });
    const uri = "repo://host/:scope/orgs/acme/files/a.%252F%20%C3%A9.json?rev=2";
    const expected = {
      contents: [{ uri, text: JSON.stringify({ org: "acme", name: "a.%2F é", rev: "2" }) }],
    };
    expect(await root.readResource(uri)).toMatchObject(expected);
    expect(await (await root.request("/", post("resources/read", { uri }))).json()).toMatchObject({
      result: expected,
    });
    for (const other of [
      uri + "&x=3",
      uri.replace("?rev=", "?v="),
      uri.replace(".json", ""),
      uri.replace(":scope", "other"),
    ])
      await expect(root.readResource(other)).rejects.toMatchObject({ code: -32602 });
  });

  it("keeps the first equivalent pattern and routes narrower templates before broader ones", async () => {
    const file = defineResourceTemplate({
      name: "JSON",
      handler: ({ uri, params }) => [{ uri, text: `json:${params.name}` }],
    });
    for (const reverse of [false, true]) {
      const root = defineMCP({ resourceBaseURI: "repo://host/" });
      if (reverse) root.resourceTemplate("acme/:name.json", file);
      root.resourceTemplate(":org/:id", issue).resourceTemplate("{team}/{key}", file);
      if (!reverse) root.resourceTemplate("acme/:name.json", file);
      root.resource("acme/guide.json", guide);
      const list = await root.request("/", post("resources/templates/list"));
      const { result } = await list.json();
      expect(result.resourceTemplates.map((entry: { name: string }) => entry.name)).toEqual(
        reverse ? ["JSON", "Issue"] : ["Issue", "JSON"],
      );
      for (const [path, text] of [
        ["acme/guide.json", "guide"],
        ["acme/test.json", "json:test"],
        ["other/test.json", "test.json"],
      ]) {
        expect(await root.readResource(`repo://host/${path}`)).toMatchObject({
          contents: [{ text }],
        });
      }
    }
  });

  it("retains absolute rootless templates and treats repeated names as equality constraints", async () => {
    const root = defineMCP({ resourceBaseURI: "repo://host/" })
      .resourceTemplate("urn:issue:{id}", issue)
      .resourceTemplate("pairs/{first}/{second}", {
        name: "Pair",
        handler: ({ uri }) => [{ uri, text: "pair" }],
      })
      .resourceTemplate("pairs/{id}/{id}", issue);
    for (const [uri, text] of [
      ["urn:issue:42", "42"],
      ["repo://host/pairs/a/b", "pair"],
      ["repo://host/pairs/a/%61", "a"],
    ] as const) {
      expect(await root.readResource(uri)).toMatchObject({ contents: [{ uri, text }] });
    }
  });

  it("accounts for repeated variables when a literal constrains only one occurrence", () => {
    const same = "repo://host/pairs/{id}/{id}";
    const crossing = "repo://host/pairs/{other}/latest";
    for (const [a, b] of [
      [same, crossing],
      [crossing, same],
    ] as const) {
      expect(() =>
        defineMCP().resourceTemplate(a, issue).resourceTemplate(b, issue).freeze(),
      ).toThrow(/Ambiguous/);
    }
    expect(() =>
      defineMCP()
        .resourceTemplate(`${same}/{rev}`, issue)
        .resourceTemplate("repo://host/pairs/a/b/{id}", issue)
        .freeze(),
    ).not.toThrow();
    expect(() => defineMCP().resource("repo://[::1]/a%5Bb%5D", guide).freeze()).not.toThrow();
  });

  it("rejects crossing patterns and lossy spellings before publishing any descriptors", () => {
    const create = () => defineMCP({ resourceBaseURI: "repo://host/v1/" });
    expect(() =>
      create().resourceTemplate("acme/:id", issue).resourceTemplate(":org/latest", issue).freeze(),
    ).toThrow(/acme.*latest/);
    for (const path of [
      "{a}-{b}",
      ":a-:b",
      ":id/../:rev",
      ":id(abc)/:rev",
      ":id/**:path",
      "repo://{org}/issues/{id}",
      "issues/:id?",
      "issues/{id}{?rev}",
      "issues/{+id}",
      "issues/{id}/%GG",
      "issues/{id}/[rev]",
      "{scheme}://host/{id}",
    ]) {
      expect(() => create().resourceTemplate(path, issue).freeze()).toThrow(TypeError);
    }
  });

  it("inherits the base query only for fragment-only references", async () => {
    const root = defineMCP({ resourceBaseURI: "repo://host/v1/?lang=en#tag" })
      .resourceTemplate("#section-{id}", issue)
      .resourceTemplate("?section={id}", issue);
    for (const uri of ["repo://host/v1/?lang=en#section-42", "repo://host/v1/?section=42"]) {
      expect(await root.readResource(uri)).toMatchObject({ contents: [{ uri, text: "42" }] });
    }
  });

  it("keeps explicit registration keys independent of the file address", async () => {
    const reusable = defineResourceTemplate({ ...issue, uri: "repo://host/search?id={id}" });
    const server = defineMCP()
      .resourceTemplate("file:/items/:id", reusable)
      .resourceTemplate("file:///items/{id}/", reusable);
    for (const uri of ["file:/items/42", "file:///items/42/"])
      expect(await server.readResource(uri)).toMatchObject({ contents: [{ uri, text: "42" }] });
    await expect(server.readResource("repo://host/search?id=42")).rejects.toMatchObject({
      code: -32602,
    });
  });

  it("publishes simple variables and matches a full URI with decoded path segments", async () => {
    const root = defineMCP({ resourceBaseURI: "repo://tracker/" }).resourceTemplate(
      "/issues/:id",
      issue,
    );
    const list = await root.request("/", post("resources/templates/list"));
    expect(await list.json()).toMatchObject({
      result: { resourceTemplates: [{ uriTemplate: "repo://tracker/issues/{id}" }] },
    });
    const uri = "repo://tracker/issues/hello%20world";
    const read = await root.request("/", post("resources/read", { uri }));
    expect(await read.json()).toMatchObject({
      result: { contents: [{ uri, text: "hello world" }], cacheScope: "private", ttlMs: 0 },
    });
    expect(await root.readResource(uri)).toMatchObject({
      contents: [{ uri, text: "hello world" }],
    });
    for (const other of [
      "repo://other/issues/x",
      "repo://tracker/issues/x/",
      "repo://tracker/issues/..",
      "repo://tracker/issues/%2F",
    ]) {
      await expect(root.readResource(other)).rejects.toMatchObject({ code: -32602 });
    }
    expect(() => root.resourceTemplate("/extra/:id", issue)).toThrow(/frozen/i);
    expect(() => defineMCP().resourceTemplate("repo://tracker/{+path}", issue).freeze()).toThrow(
      /simple resource path/,
    );
  });
});
