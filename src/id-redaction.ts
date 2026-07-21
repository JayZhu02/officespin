import { createHmac, randomBytes } from "node:crypto";

const PROCESS_IDENTIFIER_KEY = randomBytes(32);

/**
 * Produces a stable pseudonym for this process only. A fresh process gets a
 * fresh key, so identifiers cannot be correlated across restarts or reversed
 * from logs with a precomputed table.
 */
export function redactProcessIdentifier(value: string): string {
  const digest = createHmac("sha256", PROCESS_IDENTIFIER_KEY)
    .update(value, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `id_${digest}`;
}
