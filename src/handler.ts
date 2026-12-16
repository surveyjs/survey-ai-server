// A stateless step handler of the SurveyJS AI protocol (PROTOCOL.md §2, §8, §9) as a Web `(Request) => Response`, so
// any Fetch-API host (Next.js route, Hono, Deno, Bun, Express through a small adapter) can mount it. The prompts are
// the host's (survey-core/ai/prompts, survey-creator-core/ai/prompts: §8.5) and the step is survey-core/ai's: a browser
// runs the same step when it builds the prompt itself (local assembly). The server adds HTTP, the caps, the signed turns
// and the host's hooks; nothing is stored between steps.
import crypto from "node:crypto";
import { mergeAIPrompts, prepareAIStep, runAIStep } from "survey-core/ai";
import type {
  AIErrorBody, AIPromptBundle, AIPromptSet, AIProviderMessage, AIProviderTool, AIStepAssistantMessage, AIStepRequest, AIToolCall,
} from "survey-core/ai";

export type ProviderTool = AIProviderTool;
export type ProviderMessage = AIProviderMessage;
export type AIProvider = (input: { system: string, messages: ProviderMessage[], tools: ProviderTool[], signal: AbortSignal }) =>
  Promise<{ toolCalls: Array<{ id: string, name: string, args: any }>, usage?: { inputTokens: number, outputTokens: number } }>;

export interface AIHandlerOptions {
  // the prompt bundles of the contexts this server serves (§8.5): [surveyCorePrompts, creatorPrompts], or survey-core's
  // alone for Filter Controls; checked once, when the handler is created
  prompts: AIPromptBundle | Array<AIPromptBundle>;
  provider: AIProvider;
  signingKey: string;
  // body.contextType tells a respondent's filter ("filter") from Survey Creator's contexts
  auth?: (req: Request, body: AIStepRequest) => Promise<{ ok: boolean, userId?: string }>;
  rateLimit?: (ctx: { userId?: string, body: AIStepRequest }) => Promise<{ ok: true } | { ok: false, retryAfterSec: number }>;
  onUsage?: (ctx: { userId?: string, requestId: string, step: number, contextType: string, client: string,
    usage: { inputTokens: number, outputTokens: number } }) => void;
  stepTimeoutMs?: number;
  // codes, tool names and lengths only - never user text, context or model output
  log?: (event: object) => void;
}

// ---------- signing (§9.2) ----------
function canonicalJSON(v: any): string {
  if (Array.isArray(v)) return "[" + v.map(canonicalJSON).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => JSON.stringify(k) + ":" + canonicalJSON(v[k])).join(",") + "}";
  return JSON.stringify(v ?? null);
}
function sign(key: string, m: { conversationId: string, requestId: string, step: number, toolCalls: AIToolCall[], loadedInstructions: string[] }): string {
  return crypto.createHmac("sha256", key).update(canonicalJSON(m)).digest("base64url");
}
// the signed fields of a turn travel inside sig: "<requestId>.<step>.<hmac>"
function verify(key: string, conversationId: string, msg: AIStepAssistantMessage): { ok: boolean, requestId?: string } {
  const parts = String(msg.sig || "").split(".");
  if (parts.length !== 3) return { ok: false };
  const [requestId, step, mac] = parts;
  const expected = sign(key, { conversationId, requestId, step: Number(step), toolCalls: msg.toolCalls, loadedInstructions: msg.loadedInstructions || [] });
  const a = Buffer.from(mac), b = Buffer.from(expected);
  return { ok: a.length === b.length && crypto.timingSafeEqual(a, b), requestId };
}

// ---------- helpers ----------
const json = (status: number, body: AIErrorBody) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// §9.4: the caps are a context's. A type no bundle has gets the strictest of all (§8.4 refuses it later, after auth).
function capsOf(prompts: AIPromptSet, contextType: any): { [name: string]: number } {
  if (typeof contextType === "string" && Object.prototype.hasOwnProperty.call(prompts.contexts, contextType)) return prompts.contexts[contextType].limits.caps;
  const res: { [name: string]: number } = {};
  for (const type of Object.keys(prompts.contexts)) {
    const caps = prompts.contexts[type].limits.caps;
    for (const name of Object.keys(caps)) res[name] = res[name] === undefined ? caps[name] : Math.min(res[name], caps[name]);
  }
  return res;
}
// §9.4: the server enforces these per context; a bundle without one (its caps are a free map) would switch that limit off
const enforcedCaps = ["requestBytes", "messages", "userText", "toolResultBytes", "toolCallsPerStep"];
function checkLimits(prompts: AIPromptSet): void {
  const types = Object.keys(prompts.contexts);
  if (types.length === 0) throw new Error("prompts: no context to serve");
  for (const type of types) {
    const limits = prompts.contexts[type].limits;
    const missing = ["maxSteps"].filter(name => !isLimit((limits as any)[name]))
      .concat(enforcedCaps.filter(name => !isLimit(limits.caps[name])));
    if (missing.length) throw new Error(`prompts: the context "${type}" has no ${missing.join(", ")} in its limits`);
  }
}
const isLimit = (v: any): boolean => typeof v === "number" && Number.isFinite(v) && v > 0;
// before the body is parsed its context is not known: the largest request any context allows
function largestRequest(prompts: AIPromptSet): number {
  return Math.max(...Object.keys(prompts.contexts).map(type => prompts.contexts[type].limits.caps.requestBytes));
}

function capsError(body: AIStepRequest, caps: any): string | undefined {
  if (!body || typeof body !== "object" || !Array.isArray(body.messages) || body.messages.length === 0) return "messages missing";
  if (typeof body.protocol !== "string") return "protocol missing";
  const client: any = body.client;
  if (!client || typeof client !== "object" || typeof client.name !== "string" || !client.name || client.name.length > 100) return "client missing";
  if (typeof body.conversationId !== "string" || typeof body.requestId !== "string" || typeof body.step !== "number") return "ids missing";
  if (body.mode !== "propose" && body.mode !== "apply") return "mode";
  // the locale codes go into the system prompt (localeLine), so anything but a code is refused
  const locale: any = body.locale;
  if (locale !== undefined && (!locale || typeof locale !== "object" ||
    [locale.ui, locale.editing].some(v => v !== undefined && (typeof v !== "string" || !/^[A-Za-z0-9_-]{0,35}$/.test(v))))) return "locale";
  if (body.messages.length > caps.messages) return "too many messages";
  for (const m of body.messages as any[]) {
    if (!m || typeof m !== "object" || Array.isArray(m)) return "bad message";
    if (m.role === "user" && (typeof m.text !== "string" || m.text.length > caps.userText)) return "user text";
    if (m.role === "tool" && JSON.stringify(m.result ?? null).length > caps.toolResultBytes + 1024) return "tool result too large";
    if (!["user", "assistant", "tool"].includes(m.role)) return "bad role";
  }
  const last = body.messages[body.messages.length - 1] as any;
  if (last.role === "assistant") return "must end with a user or tool message";
  return undefined;
}

// ---------- the handler ----------
export function createAIHandler(options: AIHandlerOptions): (req: Request) => Promise<Response> {
  if (!options.signingKey) throw new Error("signingKey is required (SURVEYJS_AI_SIGNING_KEY)");
  if (!options.prompts) throw new Error("prompts is required: [surveyCorePrompts, creatorPrompts] from survey-core/ai/prompts and survey-creator-core/ai/prompts");
  // a mistake in the bundles is the developer's: it shows when the server starts, not at the first request
  const prompts = mergeAIPrompts(options.prompts);
  checkLimits(prompts);
  const requestBytes = largestRequest(prompts);
  const log = options.log || (() => {});
  return async (req: Request) => {
    // §8.4: parse -> caps -> auth -> rate limit -> protocol -> context -> signatures
    const raw = await req.text();
    if (raw.length > requestBytes) return json(400, { code: "INVALID_REQUEST", message: "Request too large." });
    let body: AIStepRequest;
    try { body = JSON.parse(raw); } catch { return json(400, { code: "INVALID_REQUEST", message: "Invalid JSON." }); }
    const caps = capsOf(prompts, !!body && typeof body === "object" ? body.contextType : undefined);
    if (raw.length > caps.requestBytes) return json(400, { code: "INVALID_REQUEST", message: "Request too large." });
    const capErr = capsError(body, caps);
    if (capErr) return json(400, { code: "INVALID_REQUEST", message: capErr });
    let userId: string | undefined;
    if (options.auth) {
      const a = await options.auth(req, body);
      if (!a.ok) return json(401, { code: "AUTH_FAILED", message: "Not authorized." });
      userId = a.userId;
    }
    if (options.rateLimit) {
      const r = await options.rateLimit({ userId, body });
      if (!r.ok) return json(429, { code: "RATE_LIMITED", message: "Rate limited.", retryAfterSec: (r as { retryAfterSec: number }).retryAfterSec });
    }
    // §8.2, §8.3: the protocol version, the context and its tools - the step core's checks, a browser's too
    const prepared = prepareAIStep(prompts, body);
    if (prepared.error) return json(400, prepared.error);
    const plan = prepared.plan;
    // the step count comes from the signed turns, so a client cannot reset it
    let stepsInRequest = 0;
    for (const m of body.messages) {
      if (m.role !== "assistant") continue;
      const v = verify(options.signingKey, body.conversationId, m);
      if (!v.ok) { log({ code: "HISTORY_TAMPERED" }); return json(400, { code: "HISTORY_TAMPERED", message: "An assistant turn failed verification." }); }
      if (v.requestId === body.requestId) stepsInRequest++;
    }
    const step = Math.max(body.step, stepsInRequest);
    if (step >= plan.limits.maxSteps) return json(400, { code: "STEP_LIMIT", message: "Too many steps for one request." });

    const encoder = new TextEncoder();
    const abort = new AbortController();
    req.signal?.addEventListener("abort", () => abort.abort());
    const timer = setTimeout(() => abort.abort(new Error("timeout")), options.stepTimeoutMs || 60000);
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (type: string, data: any) => controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
        try {
          send("status", { phase: "thinking" });
          // §9.1, §9.3, §9.5-§9.7: the prompt, load_instructions, the checks of the calls and the retry
          const result = await runAIStep(plan, body, (prompt, signal) => options.provider({ ...prompt, signal }), {
            signal: abort.signal, onLoading: () => send("status", { phase: "loading_instructions" }), log,
          });
          // a step is metered even when every call was dropped: the provider was paid for it
          options.onUsage?.({ userId, requestId: body.requestId, step, contextType: body.contextType, client: body.client.name, usage: result.usage });
          if (!result.calls.length) {
            send("error", { error: { code: "LLM_INVALID_OUTPUT", message: "The model produced no valid tool call." } });
            send("done", { usage: result.usage, stepsLeft: plan.limits.maxSteps - step - 1 });
            return;
          }
          for (const c of result.calls) {
            send(c.name === "ask_user" ? "ask_user" : c.name === "reply" ? "reply" : "tool_call", { call: c });
          }
          const mac = sign(options.signingKey, { conversationId: body.conversationId, requestId: body.requestId, step, toolCalls: result.calls, loadedInstructions: result.loaded });
          const message: AIStepAssistantMessage = { role: "assistant", toolCalls: result.calls, sig: `${body.requestId}.${step}.${mac}` };
          if (result.loaded.length) message.loadedInstructions = result.loaded;
          send("assistant", { message });
          send("done", { usage: result.usage, stepsLeft: plan.limits.maxSteps - step - 1 });
        } catch (e: any) {
          // a refused or cut-off answer was paid for too: the provider puts its usage on the error
          if (e?.usage) options.onUsage?.({ userId, requestId: body.requestId, step, contextType: body.contextType, client: body.client.name, usage: e.usage });
          const timedOut = abort.signal.reason instanceof Error && abort.signal.reason.message === "timeout";
          if (!abort.signal.aborted || timedOut) {
            const code = timedOut ? "TIMEOUT" : "LLM_UNAVAILABLE";
            log({ code, status: e?.status });
            send("error", { error: { code, message: timedOut ? "The step took too long." : "The model provider failed: " + (e?.message || e) } });
            send("done", { stepsLeft: 0 });
          }
        } finally {
          clearTimeout(timer);
          try { controller.close(); } catch { /* the client is gone */ }
        }
      },
      cancel() { abort.abort(); },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" } });
  };
}
