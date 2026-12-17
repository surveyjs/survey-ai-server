import { describe, expect, test } from "vitest";
import { loadConfig } from "../src/server/config.js";

// the container is configured by its environment only (README, "Run in a container")
const key = "k".repeat(32), token = "t".repeat(32);
const base = { SURVEYJS_AI_SIGNING_KEY: key, SURVEYJS_AI_SERVICE_TOKEN: token, SURVEYJS_AI_PROVIDER: "mock" };
const noFiles = (path: string): string => { throw new Error("no file " + path); };
const errorOf = (fn: () => unknown): string => {
  try { fn(); } catch (e: any) { return String(e?.message); }
  throw new Error("no error");
};

describe("loadConfig", () => {
  test("the defaults", () => {
    expect(loadConfig(base, noFiles)).toEqual({
      port: 8080, signingKey: key, serviceToken: token, provider: { name: "mock" },
      prompts: ["survey-core", "survey-creator-core"], stepTimeoutMs: 60000,
    });
  });
  test("one error names every missing variable", () => {
    const message = errorOf(() => loadConfig({}, noFiles));
    ["SURVEYJS_AI_SIGNING_KEY", "SURVEYJS_AI_SERVICE_TOKEN", "SURVEYJS_AI_PROVIDER"].forEach(name => expect(message, name).toContain(name));
  });
  test("a secret comes from <NAME>_FILE, without its trailing newline", () => {
    const files: { [path: string]: string } = { "/run/secrets/key": key + "\n", "/run/secrets/token": token + "\r\n" };
    const config = loadConfig({ SURVEYJS_AI_PROVIDER: "mock", SURVEYJS_AI_SIGNING_KEY_FILE: "/run/secrets/key", SURVEYJS_AI_SERVICE_TOKEN_FILE: "/run/secrets/token" },
      path => { if (path in files) return files[path]; throw new Error("ENOENT"); });
    expect([config.signingKey, config.serviceToken]).toEqual([key, token]);
  });
  test("a secret set twice, or a file that cannot be read, is an error", () => {
    expect(errorOf(() => loadConfig({ ...base, SURVEYJS_AI_SIGNING_KEY_FILE: "/k" }, () => key)))
      .toMatch(/SURVEYJS_AI_SIGNING_KEY.*SURVEYJS_AI_SIGNING_KEY_FILE/);
    const { SURVEYJS_AI_SERVICE_TOKEN: _, ...withoutToken } = base;
    expect(errorOf(() => loadConfig({ ...withoutToken, SURVEYJS_AI_SERVICE_TOKEN_FILE: "/missing" }, noFiles))).toContain("SURVEYJS_AI_SERVICE_TOKEN_FILE");
  });
  test("short secrets are refused", () => {
    const message = errorOf(() => loadConfig({ ...base, SURVEYJS_AI_SIGNING_KEY: "short", SURVEYJS_AI_SERVICE_TOKEN: "short" }, noFiles));
    ["SURVEYJS_AI_SIGNING_KEY", "SURVEYJS_AI_SERVICE_TOKEN", "32"].forEach(t => expect(message, t).toContain(t));
  });
  test("an unknown provider or prompt bundle is an error", () => {
    expect(errorOf(() => loadConfig({ ...base, SURVEYJS_AI_PROVIDER: "gemini" }, noFiles))).toMatch(/SURVEYJS_AI_PROVIDER.*anthropic, openai, mock/);
    expect(errorOf(() => loadConfig({ ...base, SURVEYJS_AI_PROMPTS: "survey-core,survey-pdf" }, noFiles))).toMatch(/SURVEYJS_AI_PROMPTS.*survey-pdf/);
    expect(errorOf(() => loadConfig({ ...base, SURVEYJS_AI_PROMPTS: " , " }, noFiles))).toContain("SURVEYJS_AI_PROMPTS");
  });
  test("the prompt bundles of SURVEYJS_AI_PROMPTS, trimmed and once each", () => {
    expect(loadConfig({ ...base, SURVEYJS_AI_PROMPTS: " survey-core , survey-core" }, noFiles).prompts).toEqual(["survey-core"]);
  });
  test("a secret file's surrounding whitespace is not part of the secret", () => {
    expect(loadConfig({ ...base, SURVEYJS_AI_SIGNING_KEY: undefined, SURVEYJS_AI_SIGNING_KEY_FILE: "/k" }, () => "  " + key + " \n\n").signingKey).toBe(key);
  });
  test("a service token with whitespace inside is refused: it cannot travel after Bearer", () => {
    expect(errorOf(() => loadConfig({ ...base, SURVEYJS_AI_SERVICE_TOKEN: "t".repeat(20) + " " + "t".repeat(20) }, noFiles))).toContain("SURVEYJS_AI_SERVICE_TOKEN");
  });
  test("anthropic needs a key: the container has no SDK profile", () => {
    expect(errorOf(() => loadConfig({ ...base, SURVEYJS_AI_PROVIDER: "anthropic" }, noFiles))).toContain("ANTHROPIC_API_KEY");
  });
  test("anthropic: the default model; the key from ANTHROPIC_API_KEY_FILE", () => {
    expect(loadConfig({ ...base, SURVEYJS_AI_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "sk-a" }, noFiles).provider)
      .toEqual({ name: "anthropic", model: "claude-opus-5-5", apiKey: "sk-a" });
    expect(loadConfig({ ...base, SURVEYJS_AI_PROVIDER: "anthropic", SURVEYJS_AI_MODEL: "claude-sonnet-5-5", ANTHROPIC_API_KEY_FILE: "/a" }, () => "sk-ant\n").provider)
      .toEqual({ name: "anthropic", model: "claude-sonnet-5-5", apiKey: "sk-ant" });
  });
  test("openai needs a model and a key; the reasoning effort is optional", () => {
    const message = errorOf(() => loadConfig({ ...base, SURVEYJS_AI_PROVIDER: "openai" }, noFiles));
    ["SURVEYJS_AI_MODEL", "OPENAI_API_KEY"].forEach(name => expect(message, name).toContain(name));
    expect(loadConfig({ ...base, SURVEYJS_AI_PROVIDER: "openai", SURVEYJS_AI_MODEL: "gpt-5.4-mini", OPENAI_API_KEY: "sk-o", SURVEYJS_AI_OPENAI_REASONING_EFFORT: "low" }, noFiles).provider)
      .toEqual({ name: "openai", model: "gpt-5.4-mini", apiKey: "sk-o", reasoningEffort: "low" });
  });
  test("PORT and SURVEYJS_AI_STEP_TIMEOUT_MS are whole numbers", () => {
    expect(loadConfig({ ...base, PORT: "3000", SURVEYJS_AI_STEP_TIMEOUT_MS: "90000" }, noFiles)).toMatchObject({ port: 3000, stepTimeoutMs: 90000 });
    const message = errorOf(() => loadConfig({ ...base, PORT: "http", SURVEYJS_AI_STEP_TIMEOUT_MS: "0" }, noFiles));
    ["PORT", "SURVEYJS_AI_STEP_TIMEOUT_MS"].forEach(name => expect(message, name).toContain(name));
    expect(errorOf(() => loadConfig({ ...base, PORT: "70000" }, noFiles))).toContain("PORT");
  });
});
