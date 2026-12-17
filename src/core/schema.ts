import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";

/** A tool schema that validates values and describes its input and output as JSON Schema. */
export type MCPSchema = StandardSchemaV1 & StandardJSONSchemaV1;
