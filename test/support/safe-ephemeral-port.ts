import type { AuthServer, AuthServerAddress } from "../../src/auth-server.js";

/**
 * Ports blocked by the WHATWG Fetch Standard (and Node's undici fetch()).
 * On Windows, ephemeral port 0 allocation occasionally lands on 5060/6000/6665-6669/10080,
 * causing transient `TypeError: fetch failed (Error: bad port)` flakes in tests.
 */
const FETCH_FORBIDDEN_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6697, 10080,
]);

export async function startServerOnFetchSafePort(
  server: AuthServer,
  maxAttempts = 8,
): Promise<AuthServerAddress> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await server.start();
    const address = server.getAddress();
    if (!address) {
      await server.stop();
      throw new Error("Server started without exposing a listening address.");
    }
    if (!FETCH_FORBIDDEN_PORTS.has(address.port) || attempt === maxAttempts) {
      return address;
    }
    await server.stop();
  }
  throw new Error("Could not allocate a fetch-safe ephemeral port.");
}
