// The configuration of the standalone server, from its environment only (README, "Run in a container"). Every problem
// is collected, so one start shows all of them. A secret X may come from the file X_FILE (Docker secrets).
import fs from "node:fs";

export type ProviderConfig =
  | { name: "anthropic", model: string, apiKey: string }
  | { name: "openai", model: string, apiKey: string, reasoningEffort?: string }
  | { name: "mock" };
export type PromptsName = "survey-core" | "survey-creator-core";

export interface ServerConfig {
  port: number;
  signingKey: string;
  serviceToken: string;
  provider: ProviderConfig;
  prompts: PromptsName[];
  stepTimeoutMs: number;
}

const providers = ["anthropic", "openai", "mock"];
const promptBundles: PromptsName[] = ["survey-core", "survey-creator-core"];
const minSecretLength = 32;

export function loadConfig(env: { [name: string]: string | undefined },
  readFile: (path: string) => string = path => fs.readFileSync(path, "utf8")): ServerConfig {
  const errors: string[] = [];
  const value = (name: string): string | undefined => {
    const v = env[name];
    return v === undefined || v.trim() === "" ? undefined : v.trim();
  };
  const secret = (name: string): string | undefined => {
    const direct = value(name), file = value(name + "_FILE");
    if (direct !== undefined && file !== undefined) { errors.push(`set ${name} or ${name}_FILE, not both`); return undefined; }
    if (file === undefined) return direct;
    try { return readFile(file).trim(); } catch { errors.push(`${name}_FILE: cannot read ${file}`); return undefined; }
  };
  const required = (name: string, v: string | undefined): string => {
    if (v === undefined) errors.push(`${name} is required`);
    return v as string;
  };
  const strong = (name: string): string => {
    const v = required(name, secret(name));
    if (v !== undefined && v.length < minSecretLength) errors.push(`${name} must be at least ${minSecretLength} characters`);
    return v;
  };
  const whole = (name: string, fallback: number, min: number, max: number): number => {
    const v = value(name);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!/^\d+$/.test(v) || n < min || n > max) errors.push(`${name} must be a whole number from ${min} to ${max}`);
    return n;
  };

  const port = whole("PORT", 8080, 0, 65535);
  const signingKey = strong("SURVEYJS_AI_SIGNING_KEY");
  const serviceToken = strong("SURVEYJS_AI_SERVICE_TOKEN");
  if (serviceToken !== undefined && /\s/.test(serviceToken)) errors.push("SURVEYJS_AI_SERVICE_TOKEN must not hold whitespace: it travels as Bearer <token>");
  const stepTimeoutMs = whole("SURVEYJS_AI_STEP_TIMEOUT_MS", 60000, 1, 3600000);

  const prompts: PromptsName[] = [];
  const listed = (value("SURVEYJS_AI_PROMPTS") ?? promptBundles.join(",")).split(",").map(s => s.trim()).filter(Boolean);
  for (const name of listed) {
    if (!promptBundles.includes(name as PromptsName)) errors.push(`SURVEYJS_AI_PROMPTS: unknown bundle ${name} (${promptBundles.join(", ")})`);
    else if (!prompts.includes(name as PromptsName)) prompts.push(name as PromptsName);
  }
  if (!listed.length) errors.push(`SURVEYJS_AI_PROMPTS lists no bundle (${promptBundles.join(", ")})`);

  let provider: ProviderConfig | undefined;
  const name = required("SURVEYJS_AI_PROVIDER", value("SURVEYJS_AI_PROVIDER"));
  if (name === "anthropic") {
    // required here, though the SDK has other sources: a container has no `ant auth login` profile
    provider = { name, model: value("SURVEYJS_AI_MODEL") ?? "claude-opus-5-5", apiKey: required("ANTHROPIC_API_KEY", secret("ANTHROPIC_API_KEY")) };
  } else if (name === "openai") {
    const reasoningEffort = value("SURVEYJS_AI_OPENAI_REASONING_EFFORT");
    provider = { name, model: required("SURVEYJS_AI_MODEL", value("SURVEYJS_AI_MODEL")), apiKey: required("OPENAI_API_KEY", secret("OPENAI_API_KEY")),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}) };
  } else if (name === "mock") {
    provider = { name };
  } else if (name !== undefined) {
    errors.push(`SURVEYJS_AI_PROVIDER: unknown provider ${name} (${providers.join(", ")})`);
  }

  if (errors.length) throw new Error("Invalid configuration:\n- " + errors.join("\n- "));
  return { port, signingKey, serviceToken, provider: provider as ProviderConfig, prompts, stepTimeoutMs };
}
