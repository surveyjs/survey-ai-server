// An example adapter, not part of the contract (PROTOCOL.md §12): copy and change it. OpenAI with forced tool use; the
// translation is survey-core/ai-adapters'. This file adds what is the server's: the key, the model, temperature or the
// reasoning effort, store: false.
import { fromOpenAIChatResponse, fromOpenAIResponsesResponse, toOpenAIChatRequest, toOpenAIResponsesRequest } from "survey-core/ai-adapters";
import type { AIProvider } from "../handler.js";

// Without reasoningEffort: Chat Completions. With it ("low", "medium", ... of a reasoning model such as gpt-5.4-mini):
// the Responses API, because Chat Completions accepts function tools from these models only with reasoning effort "none".
export function createOpenAIProvider(apiKey: string, model: string, reasoningEffort?: string): AIProvider {
  return async ({ signal, ...prompt }) => {
    const answer = reasoningEffort
      ? fromOpenAIResponsesResponse(await post(apiKey, "responses", {
        model,
        reasoning: { effort: reasoningEffort },
        parallel_tool_calls: true,
        // stateless: the handler sends the whole conversation every step
        store: false,
        ...toOpenAIResponsesRequest(prompt),
      }, signal))
      : fromOpenAIChatResponse(await post(apiKey, "chat/completions", {
        model,
        temperature: 0.2,
        parallel_tool_calls: true,
        ...toOpenAIChatRequest(prompt),
      }, signal));
    if ("error" in answer) throw Object.assign(new Error(answer.error), { usage: answer.usage });
    return answer;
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
