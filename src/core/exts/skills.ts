import { skillsId } from "../extensions.ts";
import { defineMCPPlugin } from "../mcp.ts";
import type { MCPPlugin } from "../mcp.ts";
import { MCPRequestError } from "../protocol.ts";

/** A single Markdown skill. The registration key supplies its name and URI. */
export interface MCPSkill {
  readonly description: string;
  readonly body: string;
}

/** Serve single-file skills as verifiable SKILL.md resources and expose skills/list and skills/get. */
export const skills: (definitions: Readonly<Record<string, MCPSkill>>) => MCPPlugin =
  /* @__PURE__ */ defineMCPPlugin((host, definitions: Readonly<Record<string, MCPSkill>>) => {
    const entries = new Map<string, ReturnType<typeof prepare>>();
    for (const [name, definition] of Object.entries(definitions)) {
      const skill = prepare(name, definition);
      entries.set(skill.uri, skill);
    }
    if (!entries.size) throw new TypeError("Register at least one skill");
    const mimeType = "text/markdown";
    const complete = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
    return host.extension(skillsId, {
      resources: Object.fromEntries(
        [...entries.values()].map(({ uri, frontmatter, text }) => [
          uri,
          { ...frontmatter, mimeType, handler: () => [{ uri, mimeType, text }] },
        ]),
      ),
      methods: {
        "skills/list": {
          async handler({ page }) {
            const { items, nextCursor } = page([...entries.values()]);
            return {
              ...complete,
              skills: await Promise.all(items.map((item) => item.entry())),
              nextCursor,
            };
          },
        },
        "skills/get": {
          async handler({ params }) {
            const skill = typeof params.uri === "string" && entries.get(params.uri);
            if (!skill) throw new MCPRequestError(-32602, "Unknown skill");
            return { ...complete, skill: await skill.entry() };
          },
        },
      },
    });
  });

function prepare(name: string, { description, body }: MCPSkill) {
  if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw new TypeError(`Invalid skill name: ${name}`);
  if (!description.trim() || Array.from(description).length > 1024)
    throw new TypeError(`Invalid description for skill ${name}`);
  const uri = `skill://${name}/SKILL.md`;
  const frontmatter = { name, description };
  const text = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n${body}`;
  const limit = 16 * 1024 * 1024;
  // Each UTF-16 code unit needs at most three UTF-8 bytes. Keep small manifests lazy.
  if (
    text.length > limit ||
    (text.length * 3 > limit && new TextEncoder().encode(text).length > limit)
  )
    throw new TypeError(`Skill ${name} exceeds 16 MiB including frontmatter`);
  let resource: ReturnType<typeof manifest> | undefined;
  return {
    uri,
    frontmatter,
    text,
    async entry() {
      resource ??= manifest(uri, text);
      return { uri, frontmatter, resources: [await resource] };
    },
  };
}

async function manifest(uri: string, text: string) {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
  return { uri, digest: `sha256:${hex}`, size: bytes.length };
}
