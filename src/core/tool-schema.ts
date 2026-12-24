import type { StandardSchemaV1 } from "@standard-schema/spec";
import { convertSchema } from "h3-route-tools/openapi";
import type { JSONSchemaDocument, SchemaDirection } from "h3-route-tools/openapi";

import validSchema from "../../.generated/dialect.mjs";
import { decodeHeader, isObject, MCPProtocolError } from "./protocol.ts";
import type { MCPSchemaDescriptor } from "./schema.ts";
import type { MCPToolValidate } from "./tool.ts";

interface Mirror {
  readonly header: string;
  readonly path: readonly string[];
  readonly type: "string" | "integer" | "boolean";
}

export interface ToolSchema {
  readonly input?: StandardSchemaV1;
  readonly output?: StandardSchemaV1;
  readonly inputSchema: JSONSchemaDocument;
  readonly outputSchema?: JSONSchemaDocument;
  readonly mirrors: readonly Mirror[];
}

/** Prepare the advertised schemas and the paths used to check HTTP headers together. */
export function prepareTool(name: string, validate?: MCPToolValidate): ToolSchema {
  const mirrors = new Map<string, Mirror>();
  const input = prepareSchema(name, "input", validate?.input, mirrors);
  const inputSchema = input ? input.document : { type: "object", additionalProperties: false };
  if (inputSchema?.type !== "object")
    throw new TypeError(`Expected an object input schema for tool ${name}`);
  const output = prepareSchema(name, "output", validate?.output);

  return {
    input: input?.schema,
    output: output?.schema,
    inputSchema,
    outputSchema: output?.document,
    mirrors: [...mirrors.values()],
  };
}

/** Compare the decoded header with the original argument before any defaults or transforms. */
export function checkMirrors(
  mirrors: readonly Mirror[],
  args: Record<string, unknown>,
  headers: Headers,
): void {
  for (const { path, header, type } of mirrors) {
    let value: unknown = args;
    for (const key of path)
      value = isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
    const received = decodeHeader(headers.get(header));
    if (value === null || value === undefined) {
      if (received !== null) throw new MCPProtocolError("header");
      continue;
    }
    const matches =
      type === "integer"
        ? Number.isSafeInteger(value) &&
          received !== null &&
          /^-?\d+(?:\.0+)?$/.test(received) &&
          Number(received) === value
        : type === "string"
          ? received === value
          : typeof value === "boolean" && received === String(value);
    if (!matches) throw new MCPProtocolError("header");
  }
}

// Traverse schema locations only. Examples and defaults can contain arbitrary instance data.
const maps = new Set([
  "properties",
  "$defs",
  "definitions",
  "patternProperties",
  "dependentSchemas",
]);
const arrays = new Set(["anyOf", "allOf", "oneOf", "prefixItems"]);
const singles = new Set([
  "items",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "propertyNames",
  "contentSchema",
]);

function prepareSchema(
  name: string,
  direction: SchemaDirection,
  entry: StandardSchemaV1 | MCPSchemaDescriptor | undefined,
  mirrors?: Map<string, Mirror>,
): { schema: StandardSchemaV1; document?: JSONSchemaDocument } | undefined {
  if (entry === undefined) return;
  const label = `${direction} schema of tool ${name}`;
  const bare = "~standard" in entry;
  const schema = bare ? entry : entry.schema;
  if (typeof schema?.["~standard"]?.validate !== "function")
    throw new TypeError(`Expected a Standard Schema validator for the ${label}`);

  let document: JSONSchemaDocument;
  if (bare) {
    const converted = convertSchema(schema, { direction });
    if ("error" in converted) {
      if (direction === "output" && converted.error === "unsupported") return { schema };
      throw new TypeError(
        `Cannot convert the ${label} to JSON Schema 2020-12. Supply { schema, jsonSchema } instead.`,
        {
          cause: converted.error === "failed" ? converted.cause : undefined,
        },
      );
    }
    document = converted.schema;
  } else {
    document = entry.jsonSchema;
  }
  checkDocument(document, label, mirrors);
  return { schema, document };
}

export function checkDocument(
  root: JSONSchemaDocument,
  label: string,
  mirrors?: Map<string, Mirror>,
): void {
  if (!isObject(root)) throw new TypeError(`Invalid ${label}`);
  if (root.$schema !== undefined && root.$schema !== "https://json-schema.org/draft/2020-12/schema")
    throw new TypeError(`Unsupported dialect in ${label}`);
  if (!validSchema(root))
    throw new TypeError(`Invalid ${label}`, {
      cause: "errors" in validSchema ? validSchema.errors : undefined,
    });

  // Collect targets before checking references so forward and recursive references need no expansion.
  const targets = new Set<string>();
  const references = new Set<string>();
  visit(root, "#", []);
  for (const reference of references) {
    if (!reference.startsWith("#") || !targets.has(decodeURIComponent(reference)))
      throw new TypeError(`Unresolved reference in ${label}: ${reference}`);
  }

  function visit(node: unknown, pointer: string, path?: string[]): void {
    targets.add(pointer);
    if (!isObject(node)) return;
    if (node !== root && node.$id !== undefined)
      throw new TypeError(`Unsupported embedded schema resource in ${label}`);
    for (const anchor of [node.$anchor, node.$dynamicAnchor])
      if (typeof anchor === "string") targets.add("#" + anchor);
    for (const reference of [node.$ref, node.$dynamicRef])
      if (typeof reference === "string") references.add(reference);
    if (mirrors && Object.hasOwn(node, "x-mcp-header")) addMirror(label, mirrors, node, path);
    for (const [key, child] of Object.entries(node)) {
      const location = `${pointer}/${key}`;
      if (maps.has(key) && isObject(child)) {
        for (const [field, subschema] of Object.entries(child)) {
          const token = field.replaceAll("~", "~0").replaceAll("/", "~1");
          visit(
            subschema,
            `${location}/${token}`,
            key === "properties" && path ? [...path, field] : undefined,
          );
        }
      } else if (arrays.has(key) && Array.isArray(child)) {
        for (const [index, part] of child.entries()) visit(part, `${location}/${index}`);
      } else if (singles.has(key)) visit(child, location);
    }
  }
}

function addMirror(
  label: string,
  mirrors: Map<string, Mirror>,
  schema: Record<string, unknown>,
  path?: string[],
): void {
  const token = schema["x-mcp-header"];
  const type = schema.type;
  if (
    !path?.length ||
    typeof token !== "string" ||
    !/^[-!#$%&'*+.^_`|~0-9A-Za-z]+$/.test(token) ||
    (type !== "string" && type !== "integer" && type !== "boolean")
  )
    throw new TypeError(`Invalid x-mcp-header in ${label}`);
  const header = "mcp-param-" + token.toLowerCase();
  if (mirrors.has(header)) throw new TypeError(`Duplicate ${header} in ${label}`);
  mirrors.set(header, { header, path, type });
}
