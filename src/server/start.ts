// The standalone server from its environment (README, "Run in a container"): the configuration, the model provider, the
// prompt bundles of the libraries, the step handler and the HTTP layer. main.ts runs it in the container.
import type { AddressInfo } from "node:net";
import type { AIPromptBundle } from "survey-core/ai";
import { createAIHandler, type AIProvider } from "../handler.js";
import { loadConfig, type PromptsName, type ProviderConfig } from "./config.js";
import { createAIServer } from "./http.js";

export interface StartOptions {
  // one entry per event; JSON lines on stdout by default
  log?: (entry: object) => void;
  readFile?: (path: string) => string;
}
export interface RunningServer {
  port: number;
  close(): Promise<void>;
}

// set by the application's backend; trusted, because the HTTP layer has checked the service token
const userHeader = "x-surveyjs-ai-user";

export async function start(env: { [name: string]: string | undefined }, options: StartOptions = {}): Promise<RunningServer> {
  const log = options.log ?? ((entry: object) => process.stdout.write(JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n"));
  const config = loadConfig(env, options.readFile);
  const [provider, prompts] = await Promise.all([createProvider(config.provider), loadPrompts(config.prompts)]);
  const handler = createAIHandler({
    prompts, provider, signingKey: config.signingKey, stepTimeoutMs: config.stepTimeoutMs,
    auth: async req => ({ ok: true, userId: req.headers.get(userHeader) || undefined }),
    onUsage: u => log({ event: "usage", userId: u.userId, requestId: u.requestId, step: u.step, contextType: u.contextType, client: u.client,
      inputTokens: u.usage.inputTokens, outputTokens: u.usage.outputTokens }),
    // the handler's codes (PROTOCOL.md §9.8)
    log: e => log({ event: "step", ...e }),
  });
  // a running step ends by its timeout at the latest
  const ai = createAIServer({ handler, serviceToken: config.serviceToken, log, drainTimeoutMs: config.stepTimeoutMs + 5000 });
  await new Promise<void>((resolve, reject) => {
    ai.server.once("error", reject);
    ai.server.listen(config.port, () => { ai.server.off("error", reject); resolve(); });
  });
  const port = (ai.server.address() as AddressInfo).port;
  log({ event: "listening", port, provider: config.provider.name, ...("model" in config.provider ? { model: config.provider.model } : {}), prompts: config.prompts });
  return { port, close: ai.close };
}

// the example adapters of this package (README, "Model adapters: examples"); a provider loads only its own code
export async function createProvider(config: ProviderConfig): Promise<AIProvider> {
  if (config.name === "mock") return (await import("../providers/mock.js")).createMockProvider();
  if (config.name === "openai") return (await import("../providers/openai.js")).createOpenAIProvider(config.apiKey, config.model, config.reasoningEffort);
  return (await import("../providers/anthropic.js")).createAnthropicProvider(config.model, config.apiKey);
}

async function loadPrompts(names: PromptsName[]): Promise<AIPromptBundle[]> {
  return Promise.all(names.map(async name => name === "survey-core"
    ? (await import("survey-core/ai/prompts")).surveyCorePrompts
    : (await import("survey-creator-core/ai/prompts")).creatorPrompts));
}
