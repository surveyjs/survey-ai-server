// An example adapter, not part of the contract (PROTOCOL.md §12): copy and change it. Claude through the official
// SDK. Claude Opus 5.5 rejects forced tool_choice, so the request uses tool_choice "auto"; the step core discards
// any text and asks once more when no tool was called (PROTOCOL 9.5).
import Anthropic from "@anthropic-ai/sdk";
import type { AIProvider, ProviderMessage } from "../handler.js";

export function createAnthropicProvider(model: string = "claude-opus-5-5"): AIProvider {
  // credentials from ANTHROPIC_API_KEY (or an `ant auth login` profile)
  const client = new Anthropic();
  return async ({ system, messages, tools, signal }) => {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      // refusals are rerouted by the server to a fallback model
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low" },
      system: system + "\n\nAlways answer by calling one or more of the tools. Never answer with plain text.",
      tool_choice: { type: "auto" },
      tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })),
      messages: toClaude(messages),
    }, { signal });
    if (response.stop_reason === "refusal") {
      return { toolCalls: [], usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens } };
    }
    const toolCalls = response.content
      .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use")
      .map(b => ({ id: b.id, name: b.name, args: b.input }));
    return { toolCalls, usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens } };
  };
}

// Assistant turns are tool_use blocks; tool results and user text go in user turns (the API merges
// consecutive user messages into one turn).
function toClaude(messages: ProviderMessage[]): Anthropic.Beta.BetaMessageParam[] {
  return messages.map((m): Anthropic.Beta.BetaMessageParam => {
    if (m.role === "assistant") {
      return { role: "assistant", content: m.toolCalls.map(c => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.args ?? {} })) };
    }
    if (m.role === "tool") return { role: "user", content: [{ type: "tool_result" as const, tool_use_id: m.toolCallId, content: m.content }] };
    return { role: "user", content: m.content };
  });
}
