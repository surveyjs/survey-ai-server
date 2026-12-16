// The HTTP layer of the standalone server: node:http in front of a Fetch-API step handler (createAIHandler). It serves
// POST /step to the application's backend only - the backend authorizes the user and limits the rate, then forwards the
// step with the service token and the user's id - and GET /healthz to the container runtime. Nothing of a body is logged.
import crypto from "node:crypto";
import http from "node:http";

export interface AIServerOptions {
  handler: (req: Request) => Promise<Response>;
  // the backend's bearer token (SURVEYJS_AI_SERVICE_TOKEN)
  serviceToken: string;
  // codes, paths, statuses and times only
  log?: (entry: object) => void;
  // a cap before the handler reads the body; the handler then checks the context's own limit (PROTOCOL.md §9.4)
  maxBodyBytes?: number;
  // how long close() waits for running steps before it ends them
  drainTimeoutMs?: number;
}
export interface AIServer {
  server: http.Server;
  // stop taking connections, let the running steps finish (at most drainTimeoutMs), then resolve
  close(): Promise<void>;
}

const userHeader = "x-surveyjs-ai-user";
const digest = (s: string): Buffer => crypto.createHash("sha256").update(s).digest();

export function createAIServer(options: AIServerOptions): AIServer {
  const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
  const log = options.log || (() => {});
  const expected = digest(options.serviceToken);
  // the scheme is case-insensitive (RFC 7235); both tokens are hashed: equal lengths for timingSafeEqual, and the
  // token's length is not timed either
  const authorized = (header: string | undefined): boolean =>
    crypto.timingSafeEqual(digest(/^bearer +(\S+)$/i.exec(header || "")?.[1] ?? ""), expected);
  let closing: Promise<void> | undefined;

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const path = (req.url || "/").split("?")[0];
    let userId: string | undefined;
    res.on("close", () => log({ event: "request", method: req.method, path, status: res.statusCode, ms: Date.now() - started, ...(userId ? { userId } : {}) }));
    // a step that finishes while the server drains closes its keep-alive connection, so close() does not wait for the
    // client's idle timeout
    res.on("finish", () => { if (closing) req.socket.end(); });

    if (path === "/healthz") return json(res, 200, { ok: true });
    if (path !== "/step") return json(res, 404, { code: "NOT_FOUND", message: "Not found." });
    if (req.method !== "POST") return json(res, 405, { code: "METHOD_NOT_ALLOWED", message: "Use POST." }, { Allow: "POST" });
    if (!authorized(req.headers.authorization)) return json(res, 401, { code: "AUTH_FAILED", message: "Not authorized." }, { Connection: "close" });
    userId = header(req.headers[userHeader]);

    const body = await readBody(req, maxBodyBytes).catch(() => null);
    // the client went away while it sent the body
    if (body === null) return res.destroy();
    if (body === undefined) return json(res, 400, { code: "INVALID_REQUEST", message: "Request too large." }, { Connection: "close" });

    // the client going away aborts the step, with it the model call, and stops reading its stream
    const abort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    res.on("close", () => {
      if (res.writableFinished) return;
      abort.abort();
      reader?.cancel().catch(() => {});
    });
    let response: Response;
    try {
      response = await options.handler(new Request("http://localhost" + req.url, { method: "POST", headers: toHeaders(req.headers), body, signal: abort.signal }));
    } catch (e: any) {
      log({ event: "handler_failed", error: e?.name || "Error" });
      return json(res, 500, { code: "INTERNAL_ERROR", message: "The step failed." });
    }
    const headers: { [name: string]: string } = {};
    response.headers.forEach((v, name) => { headers[name] = v; });
    res.writeHead(response.status, headers);
    if (!response.body) return res.end();
    reader = response.body.getReader();
    try {
      for (let r = await reader.read(); !r.done; r = await reader.read()) res.write(r.value);
    } catch {
      // the stream failed after its headers, or the client went away: end what was sent
    }
    res.end();
  });

  return {
    server,
    close() {
      closing ??= new Promise<void>(resolve => {
        const deadline = setTimeout(() => server.closeAllConnections(), options.drainTimeoutMs ?? 65000);
        server.close(() => { clearTimeout(deadline); resolve(); });
        server.closeIdleConnections();
      });
      return closing;
    },
  };
}

function json(res: http.ServerResponse, status: number, body: object, headers: { [name: string]: string } = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}
function header(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return s ? s : undefined;
}
function toHeaders(h: http.IncomingHttpHeaders): Headers {
  const res = new Headers();
  for (const [name, v] of Object.entries(h)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) res.append(name, one);
  }
  return res;
}
// the body as text, or undefined when it is larger than max; a larger body is read to its end, unused, so the client
// gets the answer instead of a reset connection
function readBody(req: http.IncomingMessage, max: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
    });
    req.on("end", () => resolve(size > max ? undefined : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
