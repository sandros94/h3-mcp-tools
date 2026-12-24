import type { MCPServerOptions } from "./server.ts";

/** Validate static defaults before Nitro serializes them and runtime settings before first use. */
export function validateRequestPolicy({ allowedHosts, origin }: MCPServerOptions) {
  if (
    allowedHosts !== undefined &&
    (!Array.isArray(allowedHosts) || !allowedHosts.every(validHost))
  )
    throw new TypeError("Set allowedHosts to URL hosts such as example.org or localhost:3000");
  if (origin === false || origin === undefined) return;
  if (!origin || typeof origin !== "object" || Array.isArray(origin))
    throw new TypeError("Set origin to false or an origin policy");
  const { allow, allowMissing, validate } = origin;
  if (allow !== undefined && (!Array.isArray(allow) || !allow.every(validOrigin)))
    throw new TypeError("Set origin.allow to HTTP or HTTPS origins without a trailing slash");
  if (allowMissing !== undefined && typeof allowMissing !== "boolean")
    throw new TypeError("Set origin.allowMissing to a boolean");
  if (validate !== undefined && typeof validate !== "function")
    throw new TypeError("Set origin.validate to a function");
}

function validHost(value: string) {
  // URL.host omits the scheme's default port. Check both schemes to preserve explicit :80 and :443.
  return (
    typeof value === "string" &&
    !value.includes("*") &&
    (URL.parse(`https://${value}`)?.host === value || URL.parse(`http://${value}`)?.host === value)
  );
}

export function validOrigin(value: string) {
  return (
    typeof value === "string" && /^https?:\/\//.test(value) && URL.parse(value)?.origin === value
  );
}
