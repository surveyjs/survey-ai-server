import path from "node:path";
import { fileURLToPath } from "node:url";
import { surveyCorePrompts } from "survey-core/ai-prompts";
import { creatorPrompts } from "survey-creator-core/ai-prompts";
import { createAIHandler, type AIHandlerOptions, type AIProvider } from "../src/handler.js";

export const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// the bundle the tests run on: tests/global-setup.ts rebuilds it from prompts/ before every run
export const bundleDir = path.join(pkgRoot, "dist", "bundle");
// the prompts of every context, as a host passes them: survey-core's (filter) and Survey Creator's
export const allPrompts = [surveyCorePrompts, creatorPrompts];

// the body of one step; over replaces any key
export function stepBody(over: any = {}): any {
  return Object.assign({
    protocol: "1.0", client: { name: "test" }, contextType: "property", mode: "propose", requestId: "q1", conversationId: "c1", step: 0,
    locale: { ui: "en", editing: "" }, messages: [{ role: "user", text: "hello", context: {} }],
  }, over);
}
// a provider that records its input and answers each call with the next list of calls (the last one repeats)
export function recorder(answers: Array<Array<{ id: string, name: string, args: any }>>): { provider: AIProvider, inputs: Array<any> } {
  const inputs: Array<any> = [];
  const provider: AIProvider = async (input) => {
    inputs.push(input);
    return { toolCalls: answers[Math.min(inputs.length - 1, answers.length - 1)], usage: { inputTokens: 1, outputTokens: 1 } };
  };
  return { provider, inputs };
}
export async function post(options: Partial<AIHandlerOptions> & { provider: AIProvider }, body: any): Promise<{ status: number, text: string, json: any }> {
  const handler = createAIHandler({ signingKey: "test-key", prompts: allPrompts, ...options });
  const res = await handler(new Request("http://x/api/ai/step", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, text, json };
}
// the SSE events of a step, in order
export function events(text: string): Array<{ type: string, data: any }> {
  return text.split("\n\n").filter(Boolean).map(frame => {
    const data = /^data: (.+)$/m.exec(frame)?.[1];
    return { type: /^event: (.+)$/m.exec(frame)?.[1] || "", data: data ? JSON.parse(data) : undefined };
  });
}
