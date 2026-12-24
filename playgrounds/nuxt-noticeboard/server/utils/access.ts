import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { H3Event } from "nitro";
import { clearSession, getSession, HTTPError, updateSession } from "nitro/h3";

const session = {
  name: "__Host-board",
  password: randomBytes(32).toString("base64url"),
  maxAge: 30 * 60,
  sessionHeader: false,
  cookie: { sameSite: "strict" },
} as const;

export function keyDigest(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

export async function signIn(event: H3Event, password: string) {
  const key = process.env.BOARD_OPERATOR_KEY;
  if (!key || key.length < 32) throw HTTPError.status(503, "Operator access not configured");
  if (!timingSafeEqual(Buffer.from(keyDigest(key)), Buffer.from(keyDigest(password))))
    throw HTTPError.status(401, "Invalid operator key");
  await clearSession(event, session);
  await updateSession(event, session, { operator: true });
  return { signedIn: true };
}

export async function requireOperator(event: H3Event) {
  const { data } = await getSession(event, session);
  if (data.operator !== true) throw HTTPError.status(401, "Sign in to review notices");
}

export async function signOut(event: H3Event) {
  await clearSession(event, session);
  return { signedIn: false };
}
