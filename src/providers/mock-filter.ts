// The mock model of the "filter" context (SURVEYJS_AI_PROVIDER=mock): a few phrases over the context's fields, answered
// through the protocol's tools. "demo retry" makes the first proposal compare a choice by its text: the client's check
// rejects it and the next step proposes the value.
import type { ProviderMessage } from "../handler.js";

type Call = { id: string, name: string, args: any };
let nextId = 1;
const call = (name: string, args: any): Call => ({ id: "mock_filter_" + (nextId++), name, args });
const data = (content: string): any => {
  const m = /<survey_data>\n([\s\S]*)\n<\/survey_data>/.exec(content);
  try { return m ? JSON.parse(m[1]) : undefined; } catch { return undefined; }
};
const lower = (s: any) => String(s ?? "").toLowerCase();
const quote = (v: any) => typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "\\'")}'`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const comparisons: Array<[RegExp, string]> = [
  [/\b(?:at least|no less than)\s+(-?\d+(?:\.\d+)?)/, ">="],
  [/\b(?:at most|no more than)\s+(-?\d+(?:\.\d+)?)/, "<="],
  [/\b(?:above|over|more than|greater than)\s+(-?\d+(?:\.\d+)?)/, ">"],
  [/\b(?:below|under|less than)\s+(-?\d+(?:\.\d+)?)/, "<"],
];

export function answerFilter(messages: ProviderMessage[], ctx: any): Call[] {
  const fields: Array<any> = Array.isArray(ctx.fields) ? ctx.fields : [];
  const last = messages[messages.length - 1];
  if (last.role === "tool") {
    const validation = data(last.content)?.data?.validation;
    if (validation && !validation.ok) {
      const prev = [...messages].reverse().find(m => m.role === "assistant") as any;
      const value = String(prev?.toolCalls?.find((c: Call) => c.name === "propose_filter")?.args?.value || "");
      const fixed = textsToValues(value, fields);
      if (fixed !== value) return [call("propose_filter", { value: fixed, title: titleOf(fixed, fields) })];
      return [call("reply", { kind: "failure", text: "I could not fix the filter: " + validation.findings.map((f: any) => f.message).join(" ") })];
    }
    return [call("reply", { kind: "info", text: "The filter is ready." })];
  }
  const users = messages.filter(m => m.role === "user").map(m => data((m as any).content) || {});
  const lastUser = users[users.length - 1] || {};
  let text = lower(lastUser.text);
  // the answer to the mock's question completes the description it asked about
  if (lastUser.answerTo) text = lower(users.slice(0, -1).filter(u => !u.answerTo).pop()?.text) + " " + text;
  if (/\b(poem|essay|joke|recipe|weather|story|cover letter|write code)\b/.test(text)) {
    return [call("reply", { kind: "refusal", text: "I can only turn a description of the records you need into a filter." })];
  }
  const parts = build(text, fields);
  if (!parts.length) {
    // a Filter Control shows only the question's text, so the question names the fields
    const titles = fields.slice(0, 6).map(f => String(f.title || f.name));
    const list = titles.length > 1 ? titles.slice(0, -1).join(", ") + " or " + titles[titles.length - 1] : titles.join("");
    return [call("ask_user", { question: "Which field should the filter check: " + list + "?", allowFreeText: true,
      options: fields.slice(0, 6).map(f => ({ id: String(f.name), label: String(f.title || f.name) })) })];
  }
  let value = parts.join(" and ");
  if (text.includes("demo retry")) value = valuesToTexts(value, fields);
  return [call("propose_filter", { value, title: titleOf(value, fields) })];
}

function named(text: string, field: any): boolean {
  return [field.name, field.title].some(n => !!n && new RegExp("\\b" + escapeRe(lower(n)) + "\\b").test(text));
}
function build(text: string, fields: Array<any>): string[] {
  const parts: string[] = [];
  for (const [re, op] of comparisons) {
    const m = re.exec(text);
    if (!m) continue;
    const numeric = fields.filter(f => f.valueType === "number");
    const field = fields.find(f => named(text, f) && !f.choices?.length) || (numeric.length === 1 ? numeric[0] : undefined);
    if (field) parts.push(`{${field.name}} ${op} ${m[1]}`);
    break;
  }
  for (const f of fields) {
    if (!f.choices?.length) continue;
    const hits = f.choices.filter((c: any) => new RegExp("\\b" + escapeRe(lower(c.text)) + "\\b").test(text) ||
      (lower(c.value).length > 3 && text.includes(lower(c.value))));
    if (!hits.length) continue;
    parts.push(hits.length > 1 ? `{${f.name}} anyof [${hits.map((h: any) => quote(h.value)).join(", ")}]` : `{${f.name}} = ${quote(hits[0].value)}`);
  }
  return parts;
}
// "demo retry": a choice compared by its text, which the client's check rejects
function valuesToTexts(value: string, fields: Array<any>): string {
  for (const f of fields) for (const c of f.choices || []) {
    const v = quote(c.value);
    if (value.includes(v)) return value.replace(v, quote(c.text));
  }
  return value;
}
function textsToValues(value: string, fields: Array<any>): string {
  let res = value;
  for (const f of fields) for (const c of f.choices || []) res = res.split(quote(c.text)).join(quote(c.value));
  return res;
}
function titleOf(value: string, fields: Array<any>): string {
  let title = value;
  for (const f of fields) title = title.split(`{${f.name}}`).join(String(f.title || f.name));
  return title.length > 32 ? title.substring(0, 31) + "…" : title;
}
