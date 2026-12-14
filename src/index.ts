// survey-ai-server: the AI server of SurveyJS (PROTOCOL.md). The prompts are the host's (survey-core/ai-prompts,
// survey-creator-core/ai-prompts) and the step core is survey-core/ai's. The model providers are subpaths
// (survey-ai-server/providers/anthropic, /openai, /mock), so this entry loads no provider SDK.
export { createAIHandler } from "./handler.js";
export type { AIHandlerOptions, AIProvider, ProviderMessage, ProviderTool } from "./handler.js";
