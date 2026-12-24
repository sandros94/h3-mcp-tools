export { defineMCP, defineMCPHandler, defineMCPPlugin } from "./mcp.ts";
export type { MCP, MCPOptions, MCPPlugin } from "./mcp.ts";
export type {
  MCPExtension,
  MCPExtensionCall,
  MCPExtensionMethod,
  MCPProtocolCall,
  MCPProtocolMiddleware,
  MCPProtocolResult,
} from "./extensions.ts";
export { requireClientExtension } from "./extensions.ts";
export { MCPRequestError } from "./protocol.ts";
export type { MCPCallOptions, MCPOperationMiddleware } from "./operations.ts";
export type { MCPListFilter, MCPPromptDescriptor, MCPToolDescriptor } from "./catalog.ts";
export type { MCPServerOptions } from "./server.ts";
export type { MCPChange, MCPSubscription, MCPSubscriptions } from "./subscriptions.ts";
export { elicitForm, elicitURL, supportsElicitation } from "./elicitation.ts";
export type { MCPElicitation, MCPElicitationField } from "./elicitation.ts";
export { inputRequired, readInputResponses } from "./round.ts";
export type {
  InputRequired,
  MCPInputRequest,
  MCPInputRequired,
  MCPInputResponse,
  MCPRound,
} from "./round.ts";

export type { JSONSchemaDocument } from "h3-route-tools/openapi";
export type { MCPSchema, MCPSchemaDescriptor } from "./schema.ts";
export { MCPToolError, defineTool } from "./tool.ts";
export type { MCPToolCall, MCPToolDefinition, MCPToolValidate } from "./tool.ts";

export {
  extensionResult,
  text,
  toolFailure,
  toolResult,
  toolSuccess,
  withProgress,
} from "./result.ts";
export type {
  ExplicitToolResult,
  MCPExtensionResult,
  MCPResultContent,
  MCPResult,
  MCPContent,
  MCPToolResult,
  MCPProgress,
  MCPReportProgress,
  MCPToolWork,
} from "./result.ts";

export { definePrompt, promptMessage } from "./prompt.ts";
export type {
  MCPPromptArgument,
  MCPPromptCall,
  MCPPromptCompletion,
  MCPPromptCompletionCall,
  MCPPromptDefinition,
  MCPPromptMessage,
} from "./prompt.ts";

export { defineResource, defineResourceTemplate, resourceNotFound } from "./resource.ts";
export type {
  MCPResourceCall,
  MCPResourceContent,
  MCPResourceDefinition,
  MCPResourceNotFound,
  MCPResourceTemplateDefinition,
  MCPResourceResult,
} from "./resource.ts";
export type { MCPResourceDescriptor, MCPTemplateDescriptor } from "./catalog.ts";
