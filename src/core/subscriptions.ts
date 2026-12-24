import type { H3Event } from "h3";

import { MCPProtocolError, object, prefix, rpc } from "./protocol.ts";
import { validURI } from "./resource-pattern.ts";

const methods = {
  toolsListChanged: "notifications/tools/list_changed",
  promptsListChanged: "notifications/prompts/list_changed",
  resourcesListChanged: "notifications/resources/list_changed",
} as const;

/** Yield one list change or the concrete URI of an updated resource. */
export type MCPChange = keyof typeof methods | { readonly uri: string };

/** The filter accepted for one stream, never shared across subscriptions. */
export interface MCPSubscription {
  readonly signal: AbortSignal;
  readonly notifications: Readonly<
    Partial<Record<keyof typeof methods, boolean>> & { resourceSubscriptions?: readonly string[] }
  >;
}

/** Declare supported changes and supply a cancellable source for each subscriptions/listen request. */
export interface MCPSubscriptions {
  readonly toolsListChanged?: boolean;
  readonly promptsListChanged?: boolean;
  readonly resourcesListChanged?: boolean;
  readonly resourceSubscriptions?: boolean;
  /** Authorize and register before returning the source. Iteration starts after acknowledgment. */
  readonly listen: (
    call: MCPSubscription,
    event: H3Event,
  ) => AsyncIterable<MCPChange> | Promise<AsyncIterable<MCPChange>>;
}

export function listenMethod(options: MCPSubscriptions): ReturnType<typeof rpc.method> {
  return rpc.method({
    async handler({ params, id, channel, signal }, event) {
      const requested = object(object(params).notifications);
      const notifications: Partial<Record<keyof typeof methods, boolean>> & {
        resourceSubscriptions?: string[];
      } = {};
      for (const key of Object.keys(methods) as (keyof typeof methods)[]) {
        const value = requested[key];
        if (value !== undefined && typeof value !== "boolean") throw new MCPProtocolError("params");
        if (value && options[key]) notifications[key] = true;
      }
      const resources = requested.resourceSubscriptions;
      if (resources !== undefined) {
        if (
          !Array.isArray(resources) ||
          !resources.every((value) => typeof value === "string" && validURI(value))
        )
          throw new MCPProtocolError("params");
        if (options.resourceSubscriptions) notifications.resourceSubscriptions = resources;
      }

      const _meta = { [prefix + "subscriptionId"]: id };
      const changes = await options.listen({ signal, notifications }, event);
      signal.throwIfAborted();
      await channel.notify("notifications/subscriptions/acknowledged", { notifications, _meta });
      if (!signal.aborted) {
        for await (const change of changes) {
          if (signal.aborted) break;
          if (typeof change === "string") {
            if (Object.hasOwn(methods, change) && notifications[change])
              await channel.notify(methods[change], { _meta });
          } else if (notifications.resourceSubscriptions?.includes(change.uri)) {
            await channel.notify("notifications/resources/updated", { _meta, uri: change.uri });
          }
        }
      }
      return { resultType: "complete", _meta };
    },
  });
}
