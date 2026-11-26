/**
 * Static file serving for the built dashboard (packages/dashboard/dist).
 *
 * Registered after every API route, so API routes always win. A GET that matches
 * no file falls back to index.html (single-page app), except for API-like paths
 * and paths that look like a missing asset (they get a JSON 404).
 */

import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { Hono } from "hono";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** Paths owned by the API; they never fall back to index.html. */
const RESERVED_PREFIXES = ["/api/", "/v1/", "/ws"];

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Serve `rootDir` for GET/HEAD requests not handled by earlier routes.
 * Returns false (and registers nothing) when `rootDir/index.html` does not exist.
 */
export function registerStatic(app: Hono, rootDir: string): boolean {
  const root = resolve(rootDir);
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) return false;

  app.get("*", async (c) => {
    const notFound = () =>
      c.json({ error: { code: "not_found", message: "Not found." } }, 404);

    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return notFound();
    }
    if (RESERVED_PREFIXES.some((p) => pathname === p.replace(/\/$/, "") || pathname.startsWith(p))) {
      return notFound();
    }

    // Resolve inside root; reject anything that escapes it.
    const candidate = resolve(root, "." + pathname);
    const inside = candidate === root || candidate.startsWith(root + sep);

    let filePath: string | null = null;
    if (inside && isFile(candidate)) {
      filePath = candidate;
    } else if (extname(pathname) === "") {
      filePath = indexPath; // client-side route
    }
    if (filePath === null) return notFound();

    try {
      const body = await readFile(filePath);
      const ext = extname(filePath).toLowerCase();
      const cache =
        pathname.startsWith("/assets/") && filePath !== indexPath
          ? "public, max-age=31536000, immutable"
          : "no-cache";
      return c.body(new Uint8Array(body), 200, {
        "Content-Type": MIME[ext] ?? "application/octet-stream",
        "Cache-Control": cache,
      });
    } catch {
      return notFound();
    }
  });

  return true;
}
