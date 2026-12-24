import { isObject } from "./protocol.ts";
import { validURI } from "./resource-pattern.ts";

/** Validate the wire fields shared by prompts, tool results and resource reads. */
export function isContentBlock(block: unknown, source: "prompt" | "tool"): boolean {
  if (!isObject(block) || (block._meta !== undefined && !isObject(block._meta))) return false;

  const { annotations } = block;
  if (annotations !== undefined) {
    if (!isObject(annotations)) return false;
    const { priority, audience, lastModified } = annotations;
    if (priority !== undefined && !(typeof priority === "number" && priority >= 0 && priority <= 1))
      return false;
    if (lastModified !== undefined && typeof lastModified !== "string") return false;
    if (audience !== undefined) {
      if (!Array.isArray(audience)) return false;
      for (const role of audience) if (role !== "user" && role !== "assistant") return false;
    }
  }

  switch (block.type) {
    case "text":
      return typeof block.text === "string";
    case "image":
    case "audio":
      return isMediaType(block.mimeType) && isBase64(block.data);
    case "resource_link":
      return (
        typeof block.name === "string" &&
        typeof block.uri === "string" &&
        validURI(block.uri) &&
        (block.mimeType === undefined || isMediaType(block.mimeType))
      );
    case "resource":
      return (
        isResourceContent(block.resource) &&
        (source !== "prompt" || block.resource.mimeType !== undefined)
      );
    default:
      return false;
  }
}

export function isResourceContent(item: unknown): item is Record<string, unknown> {
  if (!isObject(item) || typeof item.uri !== "string" || !validURI(item.uri)) return false;
  if (item.mimeType !== undefined && !isMediaType(item.mimeType)) return false;
  if (item._meta !== undefined && !isObject(item._meta)) return false;
  return item.text === undefined
    ? isBase64(item.blob)
    : typeof item.text === "string" && item.blob === undefined;
}

function isMediaType(value: unknown): boolean {
  return (
    typeof value === "string" &&
    /^[\w!#$%&'+.^`|~-]+\/[\w!#$%&'+.^`|~-]+(?:[ \t]*;[ \t]*[\w!#$%&'*+.^`|~-]+=(?:[\w!#$%&'*+.^`|~-]+|"(?:[^"\\\r\n]|\\[^\r\n])*"))*$/.test(
      value,
    )
  );
}

function isBase64(value: unknown): boolean {
  // Check alphabet, padding and unused bits without decoding a potentially large file.
  if (typeof value !== "string" || value.length % 4 !== 0) return false;
  if (value.endsWith("==")) return /^[A-Za-z0-9+/]*[AQgw]==$/.test(value);
  if (value.endsWith("=")) return /^[A-Za-z0-9+/]*[AEIMQUYcgkosw048]=$/.test(value);
  return !/[^A-Za-z0-9+/]/.test(value);
}
