// An example adapter, not part of the contract (PROTOCOL.md §12): copy and change it. OpenAI with forced tool use.
// Another adapter is a function with the same signature (map the tools, force a tool call, return the calls).
import type { AIProvider, ProviderMessage, ProviderTool } from "../handler.js";

type ToolCall = { id: string, name: string, args: any };

// Without reasoningEffort: Chat Completions. With it ("low", "medium", ... of a reasoning model such as gpt-5.4-mini):
// the Responses API, because Chat Completions accepts function tools from these models only with reasoning effort "none".
export function createOpenAIProvider(apiKey: string, model: string, reasoningEffort?: string): AIProvider {
  return async ({ system, messages, tools, signal }) => {
    if (reasoningEffort) {
      const data = await post(apiKey, "responses", {
        model,
        reasoning: { effort: reasoningEffort },
        tool_choice: "required",
        parallel_tool_calls: true,
        // stateless: the handler sends the whole conversation every step
        store: false,
        instructions: system,
        tools: tools.map((t: ProviderTool) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: false })),
        input: messages.flatMap(toResponsesInput),
      }, signal);
      const calls = (data.output || []).filter((o: any) => o.type === "function_call").map((o: any) => toolCall(o.call_id, o.name, o.arguments));
      return { toolCalls: calls, usage: { inputTokens: data.usage?.input_tokens || 0, outputTokens: data.usage?.output_tokens || 0 } };
    }
    const data = await post(apiKey, "chat/completions", {
      model,
      temperature: 0.2,
      tool_choice: "required",
      parallel_tool_calls: true,
      tools: tools.map((t: ProviderTool) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })),
      messages: [{ role: "system", content: system }, ...messages.map(toChatMessage)],
    }, signal);
    const msg = data.choices?.[0]?.message || {};
    const calls = (msg.tool_calls || []).map((c: any) => toolCall(c.id, c.function?.name, c.function?.arguments));
    return { toolCalls: calls, usage: { inputTokens: data.usage?.prompt_tokens || 0, outputTokens: data.usage?.completion_tokens || 0 } };
  };
}

async function post(apiKey: string, endpoint: string, body: any, signal: AbortSignal): Promise<any> {
  const res = await fetch("https://api.openai.com/v1/" + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal,
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data?.error?.message || `OpenAI HTTP ${res.status}`), { status: res.status });
  return data;
}

function toolCall(id: string, name: string, json: string | undefined): ToolCall {
  let args: any;
  try { args = JSON.parse(json || "{}"); } catch { args = undefined; }
  return { id, name, args };
}

function toChatMessage(m: ProviderMessage): any {
  if (m.role === "assistant") {
    return { role: "assistant", content: null, tool_calls: m.toolCalls.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) };
  }
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  return { role: "user", content: m.content };
}

function toResponsesInput(m: ProviderMessage): any[] {
  if (m.role === "assistant") return m.toolCalls.map(c => ({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args ?? {}) }));
  if (m.role === "tool") return [{ type: "function_call_output", call_id: m.toolCallId, output: m.content }];
  return [{ role: "user", content: m.content }];
}
