import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { createAIServer } from "../src/server/http.js";

// The HTTP layer of the standalone server: routes, the service token, the body cap, streaming, abort and drain. The
// handler is a stand-in here; tests/server-start.tests.ts runs the real one.
const token = "t".repeat(32);
const auth = { Authorization: "Bearer " + token };
type Handler = (req: Request) => Promise<Response>;
const running: Array<{ close(): Promise<void> }> = [];
afterEach(async () => { await Promise.all(running.splice(0).map(s => s.close())); });

async function serve(handler: Handler, options: { maxBodyBytes?: number, drainTimeoutMs?: number } = {}) {
  const logs: any[] = [];
  const ai = createAIServer({ handler, serviceToken: token, log: e => logs.push(e), ...options });
  await new Promise<void>(resolve => ai.server.listen(0, "127.0.0.1", resolve));
  running.push(ai);
  const url = "http://127.0.0.1:" + (ai.server.address() as AddressInfo).port;
  return { ...ai, url, logs };
}
const sse = (chunks: string[]): Response => new Response(new ReadableStream({
  start(c) { chunks.forEach(s => c.enqueue(new TextEncoder().encode(s))); c.close(); },
}), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
const step = (url: string, init: RequestInit = {}) => fetch(url + "/step", { method: "POST", body: "{}", ...init, headers: { ...auth, ...(init.headers as any) } });

describe("createAIServer", () => {
  test("GET /healthz answers without a token and without the handler", async () => {
    let calls = 0;
    const s = await serve(async () => { calls++; return sse([]); });
    const res = await fetch(s.url + "/healthz");
    expect([res.status, await res.json(), calls]).toEqual([200, { ok: true }, 0]);
  });
  test("the Bearer scheme is case-insensitive and may be followed by several spaces (RFC 7235)", async () => {
    let calls = 0;
    const s = await serve(async () => { calls++; return sse([]); });
    for (const header of ["bearer " + token, "BEARER " + token, "Bearer   " + token]) {
      expect((await fetch(s.url + "/step", { method: "POST", body: "{}", headers: { Authorization: header } })).status, header).toBe(200);
    }
    expect(calls).toBe(3);
  });
  test("POST /step without the service token, or with another one, is AUTH_FAILED and never reaches the handler", async () => {
    let calls = 0;
    const s = await serve(async () => { calls++; return sse([]); });
    for (const headers of [{}, { Authorization: "Bearer " + "x".repeat(32) }, { Authorization: "Bearer short" }, { Authorization: token }]) {
      const res = await fetch(s.url + "/step", { method: "POST", body: "{}", headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ code: "AUTH_FAILED", message: "Not authorized." });
    }
    expect(calls).toBe(0);
  });
  test("the handler gets the body and the headers; its status, headers and body come back", async () => {
    let seen: { method: string, body: string, user: string | null } | undefined;
    const s = await serve(async req => {
      seen = { method: req.method, body: await req.text(), user: req.headers.get("x-surveyjs-ai-user") };
      return sse(["event: status\ndata: {}\n\n", "event: done\ndata: {}\n\n"]);
    });
    const res = await step(s.url, { body: "{\"a\":1}", headers: { "X-SurveyJS-AI-User": "u1" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(await res.text()).toBe("event: status\ndata: {}\n\nevent: done\ndata: {}\n\n");
    expect(seen).toEqual({ method: "POST", body: "{\"a\":1}", user: "u1" });
  });
  test("an error answer of the handler keeps its status and JSON", async () => {
    const s = await serve(async () => new Response(JSON.stringify({ code: "INVALID_REQUEST", message: "x" }), { status: 400, headers: { "Content-Type": "application/json" } }));
    const res = await step(s.url);
    expect([res.status, await res.json()]).toEqual([400, { code: "INVALID_REQUEST", message: "x" }]);
  });
  test("each event reaches the client as the handler sends it, before the step ends", async () => {
    const release = deferred();
    const s = await serve(async () => new Response(new ReadableStream({
      async start(c) {
        c.enqueue(new TextEncoder().encode("event: status\ndata: {}\n\n"));
        await release.promise;
        c.enqueue(new TextEncoder().encode("event: done\ndata: {}\n\n"));
        c.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } }));
    const reader = (await step(s.url)).body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("event: status\ndata: {}\n\n");
    release.resolve();
    let rest = "";
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
    expect(rest).toBe("event: done\ndata: {}\n\n");
  });
  test("a body over maxBodyBytes is INVALID_REQUEST and never reaches the handler", async () => {
    let calls = 0;
    const s = await serve(async () => { calls++; return sse([]); }, { maxBodyBytes: 100 });
    const res = await step(s.url, { body: "x".repeat(101) });
    expect([res.status, await res.json(), calls]).toEqual([400, { code: "INVALID_REQUEST", message: "Request too large." }, 0]);
    expect((await step(s.url, { body: "x".repeat(100) })).status).toBe(200);
  });
  test("another method on /step is 405, another path 404", async () => {
    const s = await serve(async () => sse([]));
    const get = await fetch(s.url + "/step", { headers: auth });
    expect([get.status, get.headers.get("allow")]).toEqual([405, "POST"]);
    expect((await fetch(s.url + "/api/ai/step", { method: "POST", headers: auth, body: "{}" })).status).toBe(404);
  });
  test("a handler that throws is a 500 without its message", async () => {
    const s = await serve(async () => { throw new Error("secret detail"); });
    const res = await step(s.url);
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain("secret detail");
  });
  test("a client that goes away aborts the handler's request and cancels its stream", async () => {
    const aborted = deferred(), cancelled = deferred();
    const s = await serve(async req => {
      req.signal.addEventListener("abort", () => aborted.resolve());
      return new Response(new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode("event: status\ndata: {}\n\n")); },
        cancel() { cancelled.resolve(); },
      }), { headers: { "Content-Type": "text/event-stream" } });
    });
    const client = new AbortController();
    const reader = (await step(s.url, { signal: client.signal })).body!.getReader();
    await reader.read();
    client.abort();
    const within = (p: Promise<void>) => Promise.race([p.then(() => "done"), new Promise(r => setTimeout(() => r("still running"), 2000))]);
    await expect(within(aborted.promise)).resolves.toBe("done");
    await expect(within(cancelled.promise)).resolves.toBe("done");
  });
  test("one log line per request: method, path, status, user and time, never the body", async () => {
    const s = await serve(async () => sse(["event: done\ndata: {}\n\n"]));
    await (await step(s.url, { body: "{\"text\":\"the user's words\"}", headers: { "X-SurveyJS-AI-User": "u1" } })).text();
    await (await fetch(s.url + "/step", { method: "POST", body: "{}" })).text();
    await new Promise(r => setTimeout(r, 50));
    const requests = s.logs.filter(e => e.event === "request");
    expect(requests).toEqual([
      { event: "request", method: "POST", path: "/step", status: 200, ms: expect.any(Number), userId: "u1" },
      { event: "request", method: "POST", path: "/step", status: 401, ms: expect.any(Number) },
    ]);
    expect(JSON.stringify(s.logs)).not.toContain("the user's words");
  });
  test("close() lets a running step finish, then resolves; new connections are refused", async () => {
    const release = deferred();
    const s = await serve(async () => new Response(new ReadableStream({
      async start(c) {
        c.enqueue(new TextEncoder().encode("event: status\ndata: {}\n\n"));
        await release.promise;
        c.enqueue(new TextEncoder().encode("event: done\ndata: {}\n\n"));
        c.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } }));
    const res = await step(s.url);
    const reader = res.body!.getReader();
    await reader.read();
    let closed = false;
    const closing = s.close().then(() => { closed = true; });
    await new Promise(r => setTimeout(r, 50));
    expect(closed).toBe(false);
    await expect(fetch(s.url + "/healthz")).rejects.toThrow();
    release.resolve();
    let rest = "";
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
    expect(rest).toBe("event: done\ndata: {}\n\n");
    // the finished step's keep-alive connection is closed by the server, not left to the client's idle timeout
    const finished = Date.now();
    await closing;
    expect([closed, Date.now() - finished < 1000]).toEqual([true, true]);
  });
  test("close() ends a step that outlives drainTimeoutMs", async () => {
    const s = await serve(async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("event: status\ndata: {}\n\n")); } }),
      { headers: { "Content-Type": "text/event-stream" } }), { drainTimeoutMs: 200 });
    const reader = (await step(s.url)).body!.getReader();
    await reader.read();
    const started = Date.now();
    await s.close();
    expect(Date.now() - started).toBeLessThan(2000);
    await expect((async () => { for (let r = await reader.read(); !r.done; r = await reader.read()); })()).rejects.toThrow();
  });
});
