import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import type { JSONSchemaDocument } from "h3-route-tools/openapi";

/** Pair a validator with the JSON Schema to publish instead of calling its converter. */
export interface MCPSchemaDescriptor {
  readonly schema: StandardSchemaV1;
  /** Describe the raw tool arguments or the final structured result, not the handler's intermediate values. */
  readonly jsonSchema: JSONSchemaDocument;
}

/** A tool validator with either automatic conversion or an explicit JSON Schema document. */
export type MCPSchema = (StandardSchemaV1 & StandardJSONSchemaV1) | MCPSchemaDescriptor;

type Validator<T> = T extends StandardSchemaV1
  ? T
  : T extends MCPSchemaDescriptor
    ? T["schema"]
    : never;

export type SchemaInput<T> = StandardSchemaV1.InferInput<Validator<T>>;
export type SchemaOutput<T> = StandardSchemaV1.InferOutput<Validator<T>>;
