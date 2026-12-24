import { defineMiddleware } from "nitro";
import { assertBodySize, HTTPError } from "nitro/h3";

export default defineMiddleware((event) => {
  const headers = event.res.headers;
  headers.set("content-security-policy", "frame-ancestors 'none'; base-uri 'none'");
  headers.set("referrer-policy", "strict-origin");
  headers.set("cache-control", "no-store");
  event.res.errHeaders.set("cache-control", "no-store");
  if (event.req.method === "GET" || event.req.method === "HEAD") return;

  const origin = process.env.BOARD_ORIGIN;
  const url = origin && URL.parse(origin);
  if (
    !url ||
    url.origin !== origin ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))
  )
    throw HTTPError.status(
      503,
      "Set BOARD_ORIGIN to the public HTTPS origin or HTTP localhost origin",
    );
  const supplied = event.req.headers.get("origin");
  if (
    event.url.origin !== origin ||
    (supplied !== origin && !(event.url.pathname === "/mcp" && supplied === null))
  )
    throw HTTPError.status(403, "Forbidden");
  assertBodySize(event, 8192);
});
