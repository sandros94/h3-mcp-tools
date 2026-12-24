import type { H3Event } from "h3";

import { isResourceContent } from "./content.ts";
import type { MCPProtocolResult } from "./extensions.ts";
import { observer, operationSnapshot } from "./middleware.ts";
import type { Middleware } from "./middleware.ts";
import { executePrompt, executeTool, invoke } from "./operations.ts";
import type { Executable, Invocation, MCPOperationMiddleware } from "./operations.ts";
import type {
  MCPPromptArgument,
  MCPPromptCall,
  MCPPromptCompletion,
  MCPPromptCompletionCall,
  MCPPromptDefinition,
  PromptReturn,
} from "./prompt.ts";
import { MCPProtocolError } from "./protocol.ts";
import {
  insertPattern,
  matchResource,
  preparePattern,
  resolveResource,
  validURI,
} from "./resource-pattern.ts";
import type { ResourcePattern } from "./resource-pattern.ts";
import { resourceNotFound } from "./resource.ts";
import type {
  MCPResourceCall,
  MCPResourceDefinition,
  MCPResourceTemplateDefinition,
  MCPResourceResult,
} from "./resource.ts";
import { InputRequired } from "./round.ts";
import type { MCPInputRequired } from "./round.ts";
import { prepareTool } from "./tool-schema.ts";
import type { ToolSchema } from "./tool-schema.ts";
import type { MCPToolCall, MCPToolDefinition, MCPToolValidate } from "./tool.ts";

/** A published tool does not expose a handler, middleware or the server's schema objects. */
export type MCPToolDescriptor = Pick<
  MCPToolDefinition,
  "title" | "description" | "icons" | "annotations" | "_meta"
> &
  Pick<ToolSchema, "inputSchema" | "outputSchema"> & { readonly name: string };
export type MCPPromptDescriptor = Pick<
  MCPPromptDefinition,
  "title" | "description" | "icons" | "_meta"
> & {
  readonly name: string;
  readonly arguments?: readonly (MCPPromptArgument & { name: string })[];
};

/** Filter an entire list before pagination. Direct calls do not use listing filters. */
export type MCPListFilter<T> = (
  entries: readonly T[],
  event: H3Event,
) => readonly T[] | Promise<readonly T[]>;

type ResourceMetadata = Pick<
  MCPResourceDefinition,
  "name" | "title" | "description" | "mimeType" | "icons" | "_meta"
>;
export type MCPResourceDescriptor = ResourceMetadata & { readonly uri: string };
export type MCPTemplateDescriptor = ResourceMetadata & { readonly uriTemplate: string };

export interface Scope {
  readonly base?: string;
  readonly resourceBaseURI?: string;
  readonly listResources?: MCPListFilter<MCPResourceDescriptor>;
  readonly listResourceTemplates?: MCPListFilter<MCPTemplateDescriptor>;
  readonly middleware?: readonly MCPOperationMiddleware[];
  readonly listTools?: MCPListFilter<MCPToolDescriptor>;
  readonly listPrompts?: MCPListFilter<MCPPromptDescriptor>;
  readonly entries: Registration[];
}

export type ToolRegistration = Pick<
  MCPToolDefinition,
  "title" | "description" | "icons" | "annotations" | "_meta"
> &
  Executable<never> & { validate?: MCPToolValidate | undefined };

export type PromptRegistration = Pick<
  MCPPromptDefinition,
  "title" | "description" | "icons" | "_meta"
> & {
  middleware?: readonly Middleware<never, PromptReturn>[];
  handler: (call: never, event: H3Event) => ReturnType<MCPPromptDefinition["handler"]>;
  arguments?: Readonly<Record<string, MCPPromptArgument>> | undefined;
  complete?: (call: never, event: H3Event) => MCPPromptCompletion | Promise<MCPPromptCompletion>;
};

type Registration =
  | {
      kind: "resource" | "template" | "path";
      name: string;
      definition: MCPResourceTemplateDefinition;
      extension?: string;
    }
  | { kind: "tool"; name: string; definition: ToolRegistration }
  | { kind: "prompt"; name: string; definition: PromptRegistration }
  | { kind: "mount"; name: string; scope: Scope };
type Prepared<T, D> = { descriptor: T; operation: D; scopes: Scope[] };
type Tool = Executable<MCPToolCall> & { schema: ToolSchema };
type Prompt = Executable<MCPPromptCall> & {
  description?: string;
  arguments: Readonly<Record<string, MCPPromptArgument>>;
  complete?: (
    call: MCPPromptCompletionCall,
    event: H3Event,
  ) => MCPPromptCompletion | Promise<MCPPromptCompletion>;
};

/** Compile a registration tree into a catalog shared by native and HTTP execution. */
export class Catalog {
  readonly tools = new Map<string, Prepared<MCPToolDescriptor, Tool>>();
  readonly prompts = new Map<string, Prepared<MCPPromptDescriptor, Prompt>>();
  readonly resources = new Map<string, Prepared<MCPResourceDescriptor, MCPResourceDefinition>>();
  readonly templates = new Map<
    string,
    Prepared<MCPTemplateDescriptor, MCPResourceTemplateDefinition & ResourcePattern>
  >();
  readonly #patterns: (MCPResourceTemplateDefinition & ResourcePattern)[] = [];
  readonly scopes: Scope[] = [];

  readonly #extensions: ReadonlyMap<string, unknown>;

  constructor(scope: Scope, extensions: ReadonlyMap<string, unknown>) {
    this.#extensions = extensions;
    this.collect(scope, [], "");
  }

  async callTool(name: string, args: unknown, invocation: Invocation): Promise<MCPProtocolResult> {
    const tool = this.tools.get(name);
    if (!tool) throw new MCPProtocolError("tool");
    return executeTool(name, args, tool.operation, invocation, this.#extensions);
  }

  async getPrompt(
    name: string,
    args: Record<string, string>,
    invocation: Invocation,
  ): ReturnType<typeof executePrompt> {
    const prompt = this.prompts.get(name);
    if (!prompt) throw new MCPProtocolError("prompt");
    return executePrompt(name, args, prompt.operation, invocation);
  }

  async readResource(
    uri: string,
    { signal, event, round }: Invocation,
  ): Promise<MCPResourceResult | MCPInputRequired> {
    if (!validURI(uri)) throw new MCPProtocolError("params");
    const exact = this.resources.get(uri);
    const match = exact
      ? { target: exact.operation, params: {} }
      : matchResource(this.#patterns, uri);
    if (!match) throw new MCPProtocolError("resource", uri);

    const { target, params } = match;
    const contents = await invoke<MCPResourceCall>(
      target,
      { ...round, name: target.name, uri, params, signal },
      event,
    );
    if (contents === resourceNotFound()) throw new MCPProtocolError("resource", uri);
    const interim = InputRequired.read(contents, round);
    if (interim) return interim;
    if (!Array.isArray(contents)) throw new TypeError(`Invalid contents from ${target.name}`);
    for (const item of contents) {
      if (!isResourceContent(item)) throw new TypeError(`Invalid contents from ${target.name}`);
    }
    return { resultType: "complete", ttlMs: 0, cacheScope: "private", contents };
  }

  private collect(registration: Scope, parents: Scope[], prefix: string) {
    // A nested registration can occur under several mounts. Each traversal owns its filters.
    const scope = { ...registration };
    this.scopes.push(scope);
    const scopes = [...parents, scope];
    const base = join(prefix, scope.base);
    const middleware = scopes
      .flatMap((parent) => parent.middleware ?? [])
      .map((layer) => observer(layer, operationSnapshot));
    for (const entry of scope.entries) {
      const name = join(base, entry.name);
      if (entry.kind === "mount") {
        this.collect(entry.scope, scopes, name);
        continue;
      }
      if (entry.kind === "resource" || entry.kind === "template" || entry.kind === "path") {
        const definition = entry.definition;
        const fallback =
          definition.baseURI ??
          scopes.findLast((parent) => parent.resourceBaseURI !== undefined)?.resourceBaseURI;
        const { name: titleName, title, description, mimeType, icons, _meta } = definition;
        const metadata = { name: titleName, title, description, mimeType, icons, _meta };
        const operation = {
          ...definition,
          middleware: [...middleware, ...(definition.middleware ?? [])],
        };
        if (entry.kind === "resource") {
          const uri = resolveResource(entry.name, fallback);
          if (entry.extension && this.resources.has(uri))
            throw new TypeError(
              `MCP extension ${entry.extension} requires a resource already registered at ${uri}`,
            );
          if (!duplicate(this.resources, uri))
            this.resources.set(uri, {
              scopes,
              descriptor: snapshot({ ...metadata, uri }),
              operation,
            });
        } else {
          const template = { ...operation, ...preparePattern(entry.name, entry.kind, fallback) };
          const { uriTemplate } = template;
          const existing = insertPattern(this.#patterns, template);
          if (existing) {
            warnDuplicate(uriTemplate, existing);
            continue;
          }
          this.templates.set(uriTemplate, {
            scopes,
            descriptor: snapshot({ ...metadata, uriTemplate }),
            operation: template,
          });
        }
        continue;
      }
      if (!entry.name) throw new TypeError(`Expected a ${entry.kind} name`);
      if (duplicate(entry.kind === "tool" ? this.tools : this.prompts, name)) continue;
      const { title, description, icons, _meta } = entry.definition;
      const metadata = { name, title, description, icons, _meta };
      // Each definition was typed against its own schema or descriptors. Check those before invoking it.
      if (entry.kind === "tool") {
        const definition = entry.definition;
        const schema = prepareTool(name, definition.validate);
        const { inputSchema, outputSchema } = schema;
        const operation = definition as Executable<MCPToolCall>;
        this.tools.set(name, {
          scopes,
          descriptor: snapshot({
            ...metadata,
            annotations: definition.annotations,
            inputSchema,
            outputSchema,
          }),
          operation: {
            handler: operation.handler,
            schema,
            middleware: [...middleware, ...(operation.middleware ?? [])],
          },
        });
      } else if (entry.kind === "prompt") {
        const definition = entry.definition;
        const args = definition.arguments;
        const descriptor = snapshot({
          ...metadata,
          arguments:
            args &&
            Object.entries(args).map(([name, { title, description, required }]) => ({
              name,
              title,
              description,
              required,
            })),
        });
        const operation = definition as Prompt;
        this.prompts.set(name, {
          scopes,
          descriptor,
          operation: {
            ...operation,
            arguments: Object.fromEntries(
              (descriptor.arguments ?? []).map((arg) => [arg.name, arg]),
            ),
            middleware: [...middleware, ...(operation.middleware ?? [])],
          },
        });
      }
    }
  }
}

export async function visible<T extends { name: string }>(
  items: Iterable<Prepared<T, unknown>>,
  scopes: Scope[],
  filter: (scope: Scope) => MCPListFilter<T> | undefined,
  event: H3Event,
): Promise<T[]> {
  let entries = [...items];
  for (const scope of scopes) {
    const list = filter(scope);
    if (!list) continue;
    const branch = entries.filter((item) => item.scopes.includes(scope));
    if (!branch.length) continue;
    const allowed = new Set(
      await list(
        branch.map((item) => item.descriptor),
        event,
      ),
    );
    entries = entries.filter(
      (item) => !item.scopes.includes(scope) || allowed.has(item.descriptor),
    );
  }
  return entries.map((item) => item.descriptor);
}

// Give filters the same immutable JSON clients see, without freezing the author's objects.
function snapshot<T>(descriptor: T): T {
  return JSON.parse(JSON.stringify(descriptor), (_key, value: unknown) =>
    value && typeof value === "object" ? Object.freeze(value) : value,
  );
}

function duplicate(table: ReadonlyMap<string, unknown>, key: string): boolean {
  if (!table.has(key)) return false;
  warnDuplicate(key, key);
  return true;
}

function warnDuplicate(key: string, existing: string) {
  if (typeof process !== "undefined" && process.env.NODE_ENV === "development")
    console.warn(`Duplicate MCP registration ${key}. Keeping ${existing}.`);
}

function join(parent: string, child?: string): string {
  return [parent, child].filter(Boolean).join(".");
}
