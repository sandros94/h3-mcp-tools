/* Server fixture for `pnpm test:conformance`. Names and payloads follow
 * https://github.com/modelcontextprotocol/conformance/tree/v0.2.0/src/scenarios/server
 */
import { randomUUID } from "node:crypto";
import { EventEmitter, on } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

import {
  definePrompt,
  defineTool,
  elicitForm,
  inputRequired,
  MCPToolError,
  promptMessage,
  text,
  toolResult,
  withProgress,
} from "h3-mcp-tools";
import type { MCPChange, MCPContent, MCPElicitation, MCPOptions } from "h3-mcp-tools";

// One red pixel and two silent PCM samples.
const image = {
  type: "image",
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
} as const;
const audio = {
  type: "audio",
  mimeType: "audio/wav",
  data: "UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACAgA==",
} as const;

const askName = question("What is your name?", "name");
const greeting = defineTool({
  description: "Ask for a name before greeting the user.",
  handler({ inputResponses }) {
    const name = inputResponses?.user_name?.content?.name;
    return typeof name === "string"
      ? `Hello, ${name}!`
      : inputRequired({ inputRequests: { user_name: askName } });
  },
});

// These opaque tokens only select a fixture response. They grant no access.
const state = randomUUID();
const confirm = defineTool({
  description: "Verify an opaque confirmation token on retry.",
  handler({ inputResponses, requestState }) {
    if (requestState === undefined && inputResponses === undefined)
      return inputRequired({
        requestState: state,
        inputRequests: { confirm: question("Please confirm", "ok", "boolean") },
      });
    if (requestState !== state) throw new Error("Invalid confirmation token");
    return inputResponses?.confirm?.content?.ok === true ? "state-ok" : "Not confirmed";
  },
});

const firstStep = randomUUID();
const secondStep = randomUUID();
const multiRound = defineTool({
  description: "Ask for a name, then a color.",
  handler({ inputResponses, requestState }) {
    if (requestState === undefined)
      return inputRequired({ requestState: firstStep, inputRequests: { step1: askName } });
    if (requestState === firstStep && typeof inputResponses?.step1?.content?.name === "string")
      return inputRequired({
        requestState: secondStep,
        inputRequests: { step2: question("Favorite color?", "color") },
      });
    const color = inputResponses?.step2?.content?.color;
    if (requestState !== secondStep || typeof color !== "string")
      throw new Error("Invalid color confirmation");
    return color;
  },
});

const changes = new EventEmitter<{ change: [MCPChange] }>();
let showTool = false;
let showPrompt = false;

export const fixture: MCPOptions = {
  serverInfo: { name: "conformance-fixture", version: "1" },
  listTools: (tools) => tools.filter((tool) => showTool || tool.name !== "optional_tool"),
  listPrompts: (prompts) =>
    prompts.filter((prompt) => showPrompt || prompt.name !== "optional_prompt"),
  subscriptions: {
    toolsListChanged: true,
    promptsListChanged: true,
    listen({ signal }) {
      const pending = on(changes, "change", { signal });
      return (async function* () {
        for await (const [change] of pending) {
          yield change;
          return;
        }
      })();
    },
  },
  tools: {
    test_simple_text: {
      description: "Return text.",
      handler: () => "This is a simple text response for testing.",
    },
    test_image_content: { description: "Return a PNG.", handler: () => blocks(image) },
    test_audio_content: { description: "Return a WAV.", handler: () => blocks(audio) },
    test_embedded_resource: {
      description: "Embed text.",
      handler: () =>
        blocks(embedded("test://embedded-resource", "This is an embedded resource content.")),
    },
    test_multiple_content_types: {
      description: "Mix text, an image and a resource.",
      handler: () =>
        blocks(
          text("Multiple content types test:"),
          image,
          embedded(
            "test://mixed-content-resource",
            JSON.stringify({ test: "data", value: 123 }),
            "application/json",
          ),
        ),
    },
    test_error_handling: {
      description: "Report a deliberate failure.",
      handler() {
        throw new MCPToolError("This tool intentionally returns an error for testing");
      },
    },
    test_tool_with_progress: {
      description: "Report progress in three steps.",
      handler: () =>
        withProgress(async (progress) => {
          for (const value of [0, 50, 100]) {
            if (value) await delay(50);
            await progress?.({ progress: value, total: 100 });
          }
          return "Done";
        }),
    },
    test_missing_capability: greeting,
    test_input_required_result_capabilities: greeting,
    test_streaming_elicitation: greeting,
    test_input_required_result_elicitation: greeting,
    test_input_required_result_request_state: confirm,
    test_input_required_result_tampered_state: confirm,
    test_input_required_result_multi_round: multiRound,
    test_logging_tool: {
      description: "Log locally without notifying the client.",
      handler() {
        console.info("Logging tool called");
        return "Logged";
      },
    },
    test_trigger_tool_change: {
      description: "Toggle the optional tool.",
      handler() {
        showTool = !showTool;
        changes.emit("change", "toolsListChanged");
      },
    },
    test_trigger_prompt_change: {
      description: "Toggle the optional prompt.",
      handler() {
        showPrompt = !showPrompt;
        changes.emit("change", "promptsListChanged");
      },
    },
    optional_tool: { description: "An optional tool.", handler: () => "Optional" },
  },
  prompts: {
    test_simple_prompt: definePrompt({
      description: "Return a text prompt.",
      handler: () => [promptMessage("user", "This is a simple prompt for testing.")],
    }),
    test_prompt_with_arguments: definePrompt({
      description: "Use two arguments.",
      arguments: { arg1: { required: true }, arg2: { required: true } },
      complete: ({ argument }) => ({
        values: ["test", "testing", "paris", "park", "party"].filter((value) =>
          value.startsWith(argument.value),
        ),
      }),
      handler: ({ arguments: { arg1, arg2 } }) => [
        promptMessage("user", `Prompt with arguments: arg1='${arg1}', arg2='${arg2}'`),
      ],
    }),
    test_prompt_with_image: definePrompt({
      description: "Analyze an image.",
      handler: () => [
        promptMessage("user", image),
        promptMessage("user", "Please analyze the image above."),
      ],
    }),
    test_prompt_with_embedded_resource: definePrompt({
      description: "Process an embedded resource.",
      arguments: { resourceUri: { required: true } },
      handler: ({ arguments: { resourceUri } }) => [
        promptMessage("user", embedded(resourceUri, "Embedded resource content for testing.")),
        promptMessage("user", "Please process the embedded resource above."),
      ],
    }),
    test_input_required_result_prompt: definePrompt({
      description: "Ask for context before returning a prompt.",
      handler({ inputResponses }) {
        const context = inputResponses?.user_context?.content?.context;
        return typeof context === "string"
          ? [promptMessage("user", context)]
          : inputRequired({
              inputRequests: {
                user_context: question("What context should the prompt use?", "context"),
              },
            });
      },
    }),
    optional_prompt: definePrompt({
      description: "An optional prompt.",
      handler: () => [promptMessage("user", "Optional")],
    }),
  },
  resources: {
    "test://static-text": {
      name: "Text",
      description: "Read static text.",
      mimeType: "text/plain",
      handler: ({ uri }) => [
        { uri, mimeType: "text/plain", text: "This is the content of the static text resource." },
      ],
    },
    "test://static-binary": {
      name: "Image",
      description: "Read a PNG.",
      mimeType: image.mimeType,
      handler: ({ uri }) => [{ uri, mimeType: image.mimeType, blob: image.data }],
    },
  },
  resourceTemplates: {
    "test://template/{id}/data": {
      name: "Data",
      mimeType: "application/json",
      handler: ({ uri, params: { id } }) => [
        {
          uri,
          mimeType: "application/json",
          text: JSON.stringify({ id, templateTest: true, data: `Data for ID: ${id}` }),
        },
      ],
    },
  },
};

function blocks(...content: MCPContent[]) {
  return toolResult({ content });
}

function embedded(uri: string, text: string, mimeType = "text/plain") {
  return { type: "resource", resource: { uri, mimeType, text } } as const;
}

function question(
  message: string,
  field: string,
  type: "string" | "boolean" = "string",
): MCPElicitation {
  return elicitForm({ message, properties: { [field]: { type } }, required: [field] });
}
