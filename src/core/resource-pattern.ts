import uri from "fast-uri";

import { MCPProtocolError } from "./protocol.ts";

/** Variables in a literal registration. Dynamic paths retain the open dictionary. */
export type ResourceKeys<Path extends string> = string extends Path
  ? string
  : Braces<Path> | Segments<Before<Before<Path, "?">, "#">>;

type Before<S extends string, D extends string> = S extends `${infer Head}${D}${string}` ? Head : S;
type Braces<S extends string> = S extends `${string}{${infer Key}}${infer Rest}`
  ? Key | Braces<Rest>
  : never;
type Segments<S extends string> = S extends `${infer Head}/${infer Rest}`
  ? Segments<Head> | Segments<Rest>
  : S extends `:${infer Key}`
    ? Before<Key, ".">
    : never;

type Capture = { key: string; prefix: string; suffix: string; sameAs?: number };
type Part = string | Capture;
export interface ResourcePattern {
  uriTemplate: string;
  variables: readonly string[];
  parts: readonly Part[];
}

/** Keep absent authority distinct from an empty authority, including for file URIs. */
export function resolveResource(value: string, base?: string): string {
  const parsed = uri.parse(value);
  if (parsed.error || invalidCharacters(value))
    throw new TypeError(`Invalid resource URI: ${value}`);
  if (parsed.scheme) return value;
  if (!base || !validURI(base)) throw new TypeError(`Expected an absolute base URI for ${value}`);
  const result = uri.resolve(base, value);
  if (!validURI(result)) throw new TypeError(`Invalid resource URI: ${result}`);
  return result;
}

export function validURI(value: string): boolean {
  const parsed = uri.parse(value);
  return !!parsed.scheme && !parsed.error && !invalidCharacters(value);
}

function invalidCharacters(value: string): boolean {
  // fast-uri escapes these when parsing. We publish and match the original spelling.
  if (/[^\x21-\x7e]|["<>\\^`{|}]/.test(value) || value.indexOf("#") !== value.lastIndexOf("#"))
    return true;
  return /[[\]]/.test(value.replace(/^(?:[a-z][a-z\d+.-]*:)?\/\/[^/?#]*/i, ""));
}

// Keep the delimiters. A query value, a path segment and a fragment aren't interchangeable.
const boundary = /([:/?#&=])/;
const scalar = /^(?:[\w.~-]|%[\da-fA-F]{2})+$/;

/** Resolve only the literal directory. Never parse an inherited base as a pattern. */
export function preparePattern(
  value: string,
  syntax: "path" | "template",
  base?: string,
): ResourcePattern {
  const uriTemplate = resolveTemplate(value, syntax, base);
  const keys = new Map<string, number>();
  const parts = uriTemplate.split(boundary).map((part, index): Part => {
    if (!/[{}]/.test(part)) return part;
    const token = /^([^{}]*)\{(\w+(?:\.\w+)*)\}([^{}]*)$/.exec(part);
    if (!token)
      throw new TypeError(`Expected simple resource path variables or query values: ${value}`);

    const key = token[2]!;
    const sameAs = keys.get(key);
    if (sameAs === undefined) keys.set(key, index);

    return { key, prefix: token[1]!, suffix: token[3]!, sameAs };
  });

  if (!keys.size) throw new TypeError(`Missing resource variable: ${value}`);
  const example = parts
    .map((part) => (typeof part === "string" ? part : part.prefix + "x" + part.suffix))
    .join("");
  if (!validURI(example)) throw new TypeError(`Invalid resource URI template: ${value}`);

  return { uriTemplate, variables: [...keys.keys()], parts };
}

function resolveTemplate(value: string, syntax: "path" | "template", base?: string): string {
  // Split at literal URI delimiters before parsing path aliases. Keep `file:/` and `file:///` distinct.
  const [, scheme = "", authority = "", path = "", extra = ""] =
    /^([a-z][a-z\d+.-]*:)?(\/\/[^/?#]*)?([^?#]*)(.*)$/is.exec(value)!;
  if (/[{}]/.test(authority) || extra === "?")
    throw new TypeError(`Invalid resource URI template: ${value}`);

  const segments = path.split("/");
  let first = -1;
  for (const [i, segment] of segments.entries()) {
    if (syntax === "path" && segment.startsWith(":")) {
      const token = /^:([a-zA-Z_]\w*)(\.[\w.~-]+)?$/.exec(segment);
      if (!token) throw new TypeError(`Invalid resource variable in ${value}`);
      segments[i] = `{${token[1]}}${token[2] ?? ""}`;
    } else if (segment.includes("*") || (first !== -1 && (segment === "." || segment === ".."))) {
      throw new TypeError(`Unexpected resource path segment ${segment} in ${value}`);
    }
    if (first === -1 && segments[i]!.includes("{")) first = i;
  }

  if (scheme) return scheme + authority + segments.join("/") + extra;
  if (segments[0]!.includes(":"))
    throw new TypeError(`Expected a literal resource scheme: ${value}`);
  if (first === -1) {
    const resolved = resolveResource(authority + path, base);
    // RFC 3986 §5.2.2: a fragment alone inherits the query. A new query replaces it.
    return (extra.startsWith("?") ? resolved.split("?", 1)[0] : resolved) + extra;
  }

  const directory = first === 0 ? "./" : segments.slice(0, first).join("/") + "/";
  return resolveResource(authority + directory, base) + segments.slice(first).join("/") + extra;
}

function capture({ prefix, suffix }: Capture, part: string): string | undefined {
  if (!part.startsWith(prefix) || !part.endsWith(suffix)) return;
  const raw = part.slice(prefix.length, part.length - suffix.length);
  if (!scalar.test(raw)) return;

  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new MCPProtocolError("params");
  }
  if (decoded === "." || decoded === ".." || /[/\\\0]/.test(decoded)) return;

  return decoded;
}

/** Split once before decoding so escaped delimiters never change the resource identity. */
export function matchResource<T extends ResourcePattern>(
  patterns: readonly T[],
  value: string,
): { target: T; params: Record<string, string> } | undefined {
  if (!patterns.length) return;
  const input = value.split(boundary);

  next: for (const target of patterns) {
    if (target.parts.length !== input.length) continue;
    const params: Record<string, string> = Object.create(null);
    for (const [index, part] of target.parts.entries()) {
      if (typeof part === "string") {
        if (part !== input[index]) continue next;
        continue;
      }
      const decoded = capture(part, input[index]!);
      if (decoded === undefined || (part.sameAs !== undefined && params[part.key] !== decoded))
        continue next;
      params[part.key] = decoded;
    }
    return { target, params };
  }
}

/** Keep discovery order separate from dispatch order. A read carries no template name. */
export function insertPattern<T extends ResourcePattern>(
  patterns: T[],
  next: T,
): string | undefined {
  let position = patterns.length;
  for (const [index, current] of patterns.entries()) {
    const relation = compare(next, current);
    if (relation === "equal") return current.uriTemplate;
    if (relation === "subset") position = Math.min(position, index);
    if (relation === "partial")
      throw new TypeError(
        `Ambiguous resource templates: ${current.uriTemplate} and ${next.uriTemplate}`,
      );
  }
  patterns.splice(position, 0, next);
}

function compare(left: ResourcePattern, right: ResourcePattern) {
  if (left.parts.length !== right.parts.length) return "disjoint";
  let subset = true;
  let superset = true;
  const leftLiterals = new Map<string, string>();
  const rightLiterals = new Map<string, string>();

  for (const [index, a] of left.parts.entries()) {
    const b = right.parts[index]!;
    if (a === b) continue;
    if (typeof a === "string") {
      if (typeof b === "string" || !matchesLiteral(b, a, rightLiterals)) return "disjoint";
      if (b.sameAs !== undefined && typeof left.parts[b.sameAs] !== "string") subset = false;
      superset = false;
    } else if (typeof b === "string") {
      if (!matchesLiteral(a, b, leftLiterals)) return "disjoint";
      if (a.sameAs !== undefined && typeof right.parts[a.sameAs] !== "string") superset = false;
      subset = false;
    } else {
      const starts = a.prefix.startsWith(b.prefix);
      const ends = a.suffix.endsWith(b.suffix);
      const reverseStarts = b.prefix.startsWith(a.prefix);
      const reverseEnds = b.suffix.endsWith(a.suffix);
      if ((!starts && !reverseStarts) || (!ends && !reverseEnds)) return "disjoint";
      // A repeated variable imposes equality across captures, regardless of its spelling.
      subset &&= starts && ends && (b.sameAs === undefined || a.sameAs === b.sameAs);
      superset &&=
        reverseStarts && reverseEnds && (a.sameAs === undefined || b.sameAs === a.sameAs);
    }
  }

  if (subset && superset) return "equal";
  if (subset) return "subset";
  return superset ? "superset" : "partial";
}

function matchesLiteral(part: Capture, literal: string, values: Map<string, string>): boolean {
  const value = capture(part, literal);
  if (value === undefined) return false;
  if (values.has(part.key)) return values.get(part.key) === value;
  values.set(part.key, value);
  return true;
}
