/**
 * Loads `.env` (if present) into process.env. Import this module first in the
 * entry point: ES imports run in order, and the provider registry reads
 * EXORCIST_MODE when it is first imported. Variables already set in the real
 * environment win over the file.
 *
 * Looks in the current directory, then the repo root (two levels above
 * packages/server) so `npm run dev -w packages/server` also finds it.
 */

import { fileURLToPath } from "node:url";

const candidates = [".env", fileURLToPath(new URL("../../../.env", import.meta.url))];

for (const path of candidates) {
  try {
    process.loadEnvFile(path);
    break;
  } catch {
    // Missing or unreadable .env is fine; keys may come from the real environment.
  }
}
