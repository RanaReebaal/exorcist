/**
 * Small REST client for the Exorcist server.
 *
 * Every failure becomes an `ExorcistError` with a message a person can act on:
 * server unreachable, timeout, an error JSON from the server, or a reply that
 * is not JSON. Nothing here throws anything else, so tool handlers can turn
 * the message straight into an MCP error result.
 */

export const DEFAULT_URL = "http://localhost:8787";
export const REQUEST_TIMEOUT_MS = 10_000;

/** The `fetch` signature this client needs; tests pass a mock. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class ExorcistError extends Error {
  /** HTTP status, or undefined when no response arrived. */
  readonly status: number | undefined;
  /** Error code from the server's `{ error: { code } }` body, if any. */
  readonly code: string | undefined;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "ExorcistError";
    this.status = status;
    this.code = code;
  }
}

/** Validate and normalise the base URL: no trailing slash, http(s) only. */
export function normalizeBaseUrl(raw: string | undefined): string {
  const value = raw === undefined || raw.trim() === "" ? DEFAULT_URL : raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ExorcistError(`EXORCIST_URL is not a valid URL: "${value}".`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ExorcistError(`EXORCIST_URL must start with http:// or https://, got "${value}".`);
  }
  return value.replace(/\/+$/, "");
}

export interface ClientOptions {
  baseUrl?: string | undefined;
  fetch?: FetchLike | undefined;
  timeoutMs?: number | undefined;
}

export class ExorcistClient {
  readonly baseUrl: string;
  private readonly doFetch: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: ClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.doFetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  /** Send a request and return the parsed JSON body of a 2xx reply. */
  async request(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<unknown> {
    const init: RequestInit = {
      method,
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      signal: AbortSignal.timeout(this.timeoutMs),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    };

    let res: Response;
    try {
      res = await this.doFetch(`${this.baseUrl}${path}`, init);
    } catch (err) {
      throw new ExorcistError(this.describeNetworkError(err));
    }

    let text: string;
    try {
      text = await res.text();
    } catch {
      throw new ExorcistError(`The Exorcist server at ${this.baseUrl} closed the connection mid-reply.`);
    }

    let json: unknown;
    if (text.trim() !== "") {
      try {
        json = JSON.parse(text) as unknown;
      } catch {
        throw new ExorcistError(
          `The server at ${this.baseUrl} replied with something that is not JSON (HTTP ${res.status}). ` +
            "Check that EXORCIST_URL points at an Exorcist server.",
          res.status
        );
      }
    }

    if (!res.ok) {
      const err = readErrorBody(json);
      if (err !== undefined) {
        throw new ExorcistError(`${err.message} (${err.code}, HTTP ${res.status})`, res.status, err.code);
      }
      throw new ExorcistError(`The Exorcist server replied HTTP ${res.status}.`, res.status);
    }
    return json;
  }

  private describeNetworkError(err: unknown): string {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return `The Exorcist server at ${this.baseUrl} did not answer within ${this.timeoutMs / 1000}s.`;
    }
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err;
    const detail = cause instanceof Error ? cause.message : String(cause);
    return (
      `Cannot reach the Exorcist server at ${this.baseUrl} (${detail}). ` +
      "Start it with `npm run dev:mock` or `npm start`, or set EXORCIST_URL to where it runs."
    );
  }
}

function readErrorBody(json: unknown): { code: string; message: string } | undefined {
  if (typeof json !== "object" || json === null || !("error" in json)) return undefined;
  const error = (json as { error: unknown }).error;
  if (typeof error !== "object" || error === null) return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code !== "string" || typeof message !== "string") return undefined;
  return { code, message };
}
