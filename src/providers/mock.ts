// A test double, not a model adapter (PROTOCOL.md §12), for demos and tests.
// A deterministic stand-in for an LLM (SURVEYJS_AI_PROVIDER=mock). It reads the same prompt a real model
// gets - the context in <survey_data>, tool results - and answers only through the offered tools, so the
// whole protocol runs for real: signing, load_instructions, validation, retries, ask_user, refusals.
// It understands a small phrase set (see README); anything else gets an honest "failure" reply.
// Add "demo retry" to a request to make the first suggestion misspell a name (shows the auto-fix flow).
import type { AIProvider, ProviderMessage } from "../handler.js";
import { answerSurvey } from "./mock-survey.js";
import { answerElement, answerProperty } from "./mock-property.js";
import { answerFilter } from "./mock-filter.js";

type Call = { id: string, name: string, args: any };
let nextId = 1;
const call = (name: string, args: any): Call => ({ id: "mock_" + (nextId++), name, args });
const data = (content: string): any => {
  const m = /<survey_data>\n([\s\S]*)\n<\/survey_data>/.exec(content);
  try { return m ? JSON.parse(m[1]) : undefined; } catch { return undefined; }
};
const lower = (s: any) => String(s ?? "").toLowerCase();

export function createMockProvider(): AIProvider {
  return async ({ messages, tools }) => {
    await new Promise(r => setTimeout(r, 400));
    return { toolCalls: answer(messages, tools), usage: { inputTokens: 0, outputTokens: 0 } };
  };
}

function answer(messages: ProviderMessage[], tools: Array<{ name: string }>): Call[] {
  const users = messages.map((m, i) => ({ m, i })).filter(x => x.m.role === "user").map(x => ({ i: x.i, d: data((x.m as any).content) }));
  const ctx = [...users].reverse().find(u => u.d && typeof u.d.context === "object")?.d.context;
  const last = messages[messages.length - 1];
  if (!ctx) return [call("reply", { kind: "failure", text: "I did not receive the survey context." })];
  // a Filter Control's filter (contextType "filter"): mock-filter.ts
  if (ctx.kind === "filter") return answerFilter(messages, ctx);
  // the toolbar's survey assistant (contextType "survey"): mock-survey.ts
  if (ctx.kind === "survey") return answerSurvey(messages as any, ctx, tools);
  // the strong contexts of the property kinds and of one element: mock-property.ts
  if (ctx.kind === "property") return answerProperty(messages as any, ctx);
  if (ctx.kind === "element") return answerElement(messages as any, ctx, tools);
  const locale = lower(ctx.locales?.creator || "en");
  const target = ctx.target;

  // a tool result came back: fix a failed validation, or an instruction file was loaded
  if (last.role === "tool") {
    const loaded = last.content.startsWith("#");
    if (loaded) return [explain(ctx, locale)];
    // the results of the last turn's calls; the set_property one carries the validation
    const results: any[] = [];
    for (let i = messages.length - 1; i >= 0 && messages[i].role === "tool"; i--) results.push(data((messages[i] as any).content));
    const result = results.find(r => r?.data?.validation) || results.find(r => r?.ok === false) || results[0];
    if (result?.ok && result.data?.validation && !result.data.validation.ok) {
      const prev = [...messages].reverse().find(m => m.role === "assistant") as any;
      const value = String(prev?.toolCalls?.find((c: Call) => c.name === "set_property")?.args?.value || "");
      const fix = result.data.validation.findings.find((f: any) => f.fix)?.fix;
      const fixed = fix || correctNames(value, ctx);
      if (fixed && fixed !== value) return [call("set_property", { address: target.address, property: target.propertyName, value: fixed })];
      return [call("reply", { kind: "failure", text: "I could not fix the expression: " + result.data.validation.findings.map((f: any) => f.message).join(" ") })];
    }
    if (result?.ok === false && result.error === "RESTRICTED") return [call("reply", { kind: "refusal", text: "This change is not allowed here." })];
  }

  const lastUser = users[users.length - 1].d || {};
  let text = String(lastUser.text || "");
  let chosen: string | undefined;
  if (lastUser.answerTo) {
    // the author answered an ask_user: continue the request asked about
    chosen = lastUser.answerTo.optionId || text;
    const asked = users.filter(u => u.d && !u.d.answerTo && u.i < users[users.length - 1].i).pop();
    text = String(asked?.d?.text || "") + " ";
  }
  const t = lower(text);

  if (/explain|what does|what is this|was macht|erkl|why/.test(t)) {
    if (!target.currentValue) return [call("reply", { kind: "info", text: "There is no expression to explain yet. Describe what it should do." })];
    // the real assistant may load explain.md first; the mock does it to exercise server-side loading
    return [call("load_instructions", { name: "explain" })];
  }
  if (/letter|essay|poem|joke|recipe|weather|story|translate this|write code/.test(t)) {
    return [call("reply", { kind: "refusal", text: locale === "de" ? "Ich helfe nur bei Ausdrücken in dieser Umfrage." :
      `I can only help with expressions in this survey: writing, changing and explaining them. For example: "show when ${firstName(ctx)} is answered".` })];
  }
  if (/\brequired\b|\bhide (the |question )|\bdelete\b|\brename\b|\badd a question\b/.test(t)) {
    return [call("reply", { kind: "info", text: "That changes another property or element, which is outside this " + target.propertyName + " expression. Use \"Apply beyond this property\" to continue with the whole element." })];
  }

  const vars = allVariables(ctx);
  // ambiguity: one word of the request names several questions
  if (!chosen) {
    for (const word of t.split(/[^a-z0-9]+/).filter(w => w.length > 3)) {
      const hits = vars.filter(v => lower(v.name).includes(word) && lower(v.name) !== lower(target.address?.name) && !v.name.includes("["));
      if (hits.length > 1 && !new RegExp(word + " (matrix|question|panel|column)").test(t) && !hits.some(h => t.includes(lower(h.name)) && lower(h.name) !== word)) {
        return [call("ask_user", {
          question: `Which question holds the ${word}?`, allowFreeText: true,
          options: hits.slice(0, 6).map(h => ({ id: h.name, label: h.title ? `${h.name} - "${h.title}"` : h.name, address: { kind: "element", name: h.name } })),
        })];
      }
    }
  }
  let expression = build(t, vars, ctx, chosen);
  if (!expression) {
    return [call("reply", { kind: "failure", text: "The demo model did not understand this request. Try phrases like: \"18 or older\", \"lives in Germany or France\", \"income above 50000\", \"is a student\", \"unless None is selected in pets\", \"sum of the amount column\"." })];
  }
  if (target.currentValue && /\b(also|and also|additionally)\b/.test(t)) expression = `(${target.currentValue}) and ${expression}`;
  if (/opposite/.test(t) && target.currentValue) expression = `!(${target.currentValue})`;
  if (t.includes("demo retry")) expression = expression.replace(/\{([a-z]+)([a-z])\}/i, "{$1}");
  return [call("set_property", { address: target.address, property: target.propertyName, value: expression }),
    call("reply", { kind: "info", text: "Suggested by the demo model." })];
}

type Var = { name: string, ref: string, title?: string, type?: string, valueType?: string, choices?: Array<{ value: any, text: string }> };
function allVariables(ctx: any): Var[] {
  const res: Var[] = (ctx.variables || []).map((v: any) => ({ ...v, ref: `{${v.name}}` }));
  for (const s of ctx.scopes || []) {
    if (!Array.isArray(s.names) || s.prefix.startsWith("prev") || s.prefix.startsWith("next")) continue;
    for (const n of s.names) res.unshift({ name: n, ref: `{${s.prefix}.${n}}`, title: n });
  }
  return res;
}
function firstName(ctx: any): string { return ctx.variables?.[0]?.name || "a question"; }
function findVar(vars: Var[], words: string[]): Var | undefined {
  return vars.find(v => words.some(w => lower(v.name) === w)) || vars.find(v => words.some(w => lower(v.name).includes(w) || lower(v.title).includes(w)));
}
function quote(v: any) { return typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "\\'")}'`; }

function build(t: string, vars: Var[], ctx: any, chosen?: string): string {
  const parts: string[] = [];
  const panelAge = vars.find(v => v.ref.startsWith("{panel") && /age/i.test(v.name));
  const ageVar = (/child|kid/.test(t) && panelAge) || findVar(vars, ["age"]);
  const m1 = /(\d+)\s*(or older|or more|\+|and older)|at least (\d+)|adults?/.exec(t);
  if (m1 && ageVar) parts.push(`${ageVar.ref} >= ${m1[1] || m1[3] || 18}`);
  const numVar = chosen ? vars.find(v => v.name === chosen) : undefined;
  const cmp = /(above|over|more than|greater than|below|under|less than)\s+(\d+)/.exec(t);
  if (cmp && !(m1 && /over 18|over (\d+) years/.test(t))) {
    const op = /above|over|more|greater/.test(cmp[1]) ? ">" : "<";
    const v = numVar || vars.find(x => x.valueType === "number" && t.includes(lower(x.name))) ;
    if (v) parts.push(`${v.ref} ${op} ${cmp[2]}`);
  }
  // choices are matched in the questions the request names; without a named question, in all of them
  const named = vars.filter(v => new RegExp(`\b${lower(v.name)}\b`).test(t) || (v.title && t.includes(lower(v.title))));
  for (const v of (named.some(n => n.choices?.length) ? named : vars.filter(x => !x.name.includes("[")))) {
    if (!v.choices?.length) continue;
    const hits = v.choices.filter(c => new RegExp(`\\b${lower(c.text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t) || (lower(c.value).length > 3 && t.includes(lower(c.value))));
    if (!hits.length) continue;
    const negate = /unless|not |except|no /.test(t);
    if (v.valueType === "array") parts.push(`${v.ref} ${negate ? "notcontains" : hits.length > 1 ? "anyof" : "contains"} ${hits.length > 1 && !negate ? "[" + hits.map(h => quote(h.value)).join(", ") + "]" : quote(hits[0].value)}`);
    else parts.push(hits.length > 1 ? `${v.ref} anyof [${hits.map(h => quote(h.value)).join(", ")}]` : `${v.ref} ${negate ? "!=" : "="} ${quote(hits[0].value)}`);
  }
  const answered = /(\w+) is answered|answered (\w+)/.exec(t);
  if (answered) { const v = findVar(vars, [answered[1] || answered[2]]); if (v) parts.push(`${v.ref} notempty`); }
  const sum = /sum of the (\w+) column/.exec(t);
  if (sum) {
    const matrix = vars.find(v => /matrix/.test(lower(v.type)) || t.includes(lower(v.name)) && /matrix/.test(t));
    if (matrix) return `sumInArray(${matrix.ref}, ${quote(sum[1])})`;
  }
  if (/today/.test(t)) return "today()";
  return parts.join(" and ");
}

function correctNames(value: string, ctx: any): string {
  const names = allVariables(ctx).map(v => v.ref.slice(1, -1));
  return value.replace(/\{([^}]+)\}/g, (all, name) => {
    if (names.some(n => lower(n) === lower(name))) return all;
    const close = names.find(n => lower(n).startsWith(lower(name)) || lower(name).startsWith(lower(n)));
    return close ? `{${close}}` : all;
  });
}

function explain(ctx: any, locale: string): Call {
  const vars = allVariables(ctx);
  let text = String(ctx.target.currentValue);
  for (const v of vars) {
    if (v.title) text = text.split(v.ref).join(`"${v.title}"`);
    for (const c of v.choices || []) text = text.split(quote(c.value)).join(`"${c.text}"`);
  }
  text = text.replace(/>=/g, "is at least").replace(/<=/g, "is at most").replace(/ anyof /g, " is one of ").replace(/ notempty/g, " is answered")
    .replace(/ = /g, " is ").replace(/ != /g, " is not ").replace(/ and /g, " and ").replace(/ or /g, " or ");
  const kind = ctx.target.propertyKind === "condition" ? (locale === "de" ? "Die Bedingung ist erfüllt, wenn " : "The condition is true when ") : (locale === "de" ? "Der Wert ist " : "The value is ");
  return call("reply", { kind: "explanation", text: kind + text + "." });
}
