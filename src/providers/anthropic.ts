// An example adapter, not part of the contract (PROTOCOL.md §12): copy and change it. Claude through the official SDK;
// the translation is survey-core/ai/adapters' (tool_choice "auto" with a tools-only line in the system prompt: Claude
// Opus 5.5 rejects a forced tool_choice). This file adds what is the server's: the model, max_tokens, effort, fallbacks.
import Anthropic from "@anthropic-ai/sdk";
import { fromAnthropicResponse, toAnthropicRequest } from "survey-core/ai/adapters";
import type { AIProvider } from "../handler.js";

export function createAnthropicProvider(model: string = "claude-opus-5-5", apiKey?: string): AIProvider {
  // credentials: the key passed in, else ANTHROPIC_API_KEY (or an `ant auth login` profile)
  const client = new Anthropic(apiKey ? { apiKey } : undefined);
  return async ({ signal, ...prompt }) => {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      // refusals are rerouted by the server to a fallback model; a refusal that still comes back fails the step
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      ...toAnthropicRequest(prompt),
    }, { signal });
    const answer = fromAnthropicResponse(response);
    if ("error" in answer) throw Object.assign(new Error(answer.error), { usage: answer.usage });
    return answer;
  };
}
