// PROTO: the demo model of the strong contexts - "property" (one property of a kind: choices, columns, validators,
// mask, text, default value, logic item; propose mode) and "element" (one question, panel or page; apply mode).
// Like mock.ts it reads only the context a real model gets and answers through the offered tools, so the client
// really checks every proposal (tests for validators and masks), shows the rows card, and scopes element writes.
// "demo retry" in a request makes the first proposal fail its check, to show the round trip.
import { answerSurvey, languages, notAllowed, requestOf, turnOf, withSkills } from "./mock-survey.js";

type Call = { id: string, name: string, args: any };
let nextId = 1;
const call = (name: string, args: any): Call => ({ id: "mockp_" + (nextId++), name, args });
const lower = (s: any) => String(s ?? "").toLowerCase();
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
const slug = (s: string) => lower(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "item";
const data = (content: string): any => {
  const m = /<survey_data>\n([\s\S]*)\n<\/survey_data>/.exec(content || "");
  try { return m ? JSON.parse(m[1]) : undefined; } catch { return undefined; }
};
const textOf = (v: any): string => typeof v === "string" ? v : v && typeof v === "object" ? v.default || Object.values(v)[0] as string || "" : "";

function lastRequest(messages: any[]): { text: string, t: string, retry: boolean } {
  const users = messages.filter(m => m.role === "user").map(m => data(m.content)).filter(Boolean);
  let d = users[users.length - 1] || {};
  if (d.answerTo) d = users.filter(u => !u.answerTo).pop() || d;
  const text = String(d.text || "");
  return { text: text.replace(/\s*\(?demo retry\)?\s*/i, " ").trim(), t: lower(text).replace(/\s*\(?demo retry\)?\s*/i, " ").trim(), retry: lower(text).includes("demo retry") };
}
// the newest user text, an answer to ask_user included (lastRequest goes back to the request asked about)
function latestUserText(messages: any[]): string {
  const users = messages.filter(m => m.role === "user").map(m => data(m.content)).filter(Boolean);
  return lower(users.length ? users[users.length - 1].text : "");
}
function lastToolResults(messages: any[]): any[] {
  const res: any[] = [];
  for (let i = messages.length - 1; i >= 0 && messages[i].role === "tool"; i--) res.push(data(messages[i].content));
  return res;
}
function prevProposal(messages: any[]): any {
  const prev = [...messages].reverse().find(m => m.role === "assistant" && (m.toolCalls || []).some((c: Call) => c.name === "propose_value"));
  return prev ? prev.toolCalls.find((c: Call) => c.name === "propose_value").args : undefined;
}
const propose = (value: any, summary: string, tests?: any): Call[] => [call("propose_value", tests ? { value, tests, summary } : { value, summary })];
const info = (text: string): Call[] => [call("reply", { kind: "info", text })];
const failure = (text: string): Call[] => [call("reply", { kind: "failure", text })];

const outside = /\b(required|make it required|rename|delete|remove the question|title too|description too|also hide|another question)\b/;
const offTopic = /letter|essay|poem|joke|recipe|weather|story|write code|javascript|python/;

// ---------- property ----------
export function answerProperty(messages: any[], ctx: any): Call[] {
  const { t, retry } = lastRequest(messages);
  const kind: string = ctx.propertyKind;
  const last = messages[messages.length - 1];
  if (last.role === "tool") {
    const result = lastToolResults(messages).find(r => r?.data?.validation) || lastToolResults(messages)[0];
    const v = result?.data?.validation;
    if (result?.ok === false && result.error === "RESTRICTED") return [call("reply", { kind: "refusal", text: "This change is not allowed here." })];
    if (v && !v.ok) {
      const fixed = fix(kind, prevProposal(messages), v.findings, ctx);
      if (fixed) return [call("propose_value", fixed)];
      return failure("I could not fix it: " + v.findings.map((f: any) => f.message).join(" "));
    }
    return info("Done.");
  }
  if (offTopic.test(t)) return [call("reply", { kind: "refusal", text: "I can only help with this property of the survey." })];
  if (/explain|what does|what is this|why/.test(t)) return [call("reply", { kind: "explanation", text: explainValue(kind, ctx) })];
  const handlers: Record<string, (t: string, ctx: any, retry: boolean) => Call[] | undefined> = {
    itemvalues: itemValues, columns: columns, validators: validators, mask: mask, text: text, value: value, logicItem: logicItem,
  };
  // a property kind of the application (the plugin's custom contexts): sliderRange is known to the demo model, any
  // other kind gets a question back instead of a guess
  if (kind === "sliderRange") return sliderRange(latestUserText(messages) || t);
  if (!handlers[kind]) {
    return [call("ask_user", { question: `The demo model does not know the property kind "${kind}". What value should ${ctx.target?.propertyName || "the property"} get?`, allowFreeText: true, options: [] })];
  }
  const res = handlers[kind](t, ctx, retry);
  if (res) return res;
  if (outside.test(t)) return info(`That changes something outside ${ctx.target.propertyName}. Use "Apply beyond this property" to continue with the whole element.`);
  return failure(`The demo model did not understand this request for ${kind}. Try the examples above.`);
}

// "0 to 100 by 5", "from -10 to 10 step 2", "range 1-1000 in steps of 50"
function sliderRange(t: string): Call[] {
  const num = "(-?\\d+(?:\\.\\d+)?)";
  const range = new RegExp(num + "\\s*(?:to|-|\\.\\.|until)\\s*" + num).exec(t);
  const step = new RegExp("(?:by|step|steps of|every)\\s*" + num).exec(t);
  if (!range) {
    return [call("ask_user", { question: "Which range and step should the slider have? For example: 0 to 100 by 5.", allowFreeText: true, options: [] })];
  }
  const min = Number(range[1]);
  const max = Number(range[2]);
  const value = { min: Math.min(min, max), max: Math.max(min, max), step: step ? Math.abs(Number(step[1])) : 1 };
  return propose(value, `A range from ${value.min} to ${value.max} in steps of ${value.step}.`);
}

function itemValues(t: string, ctx: any, retry: boolean): Call[] | undefined {
  const cur: any[] = (ctx.target.currentValue || []).map((i: any) => ({ ...i }));
  const txt = (i: any) => textOf(i.text) || String(i.value);
  if (/\bother\b|none of|select all/.test(t) && !/prefer not/.test(t)) return info('"Other", "None" and "Select All" are settings of the question (showOtherItem, showNoneItem), not choices. Use "Apply beyond this property" to change the question.');
  if (/\bsort\b|alphabetic/.test(t)) {
    const sorted = [...cur].sort((a, b) => txt(a).localeCompare(txt(b)));
    return propose(sorted, "Sorts the choices by their text; the values stay the same.");
  }
  if (/values?/.test(t) && /short|lower|clean|value/.test(t) && /give|make|change|set/.test(t)) {
    const res = cur.map(i => ({ ...i, value: slug(txt(i)), text: txt(i) }));
    return propose(res, "Gives every choice a short lower-case value; conditions that compare the old values need an update.");
  }
  let m = /(?:^|\b)add (?:the )?(?:choice |option |item )?"?([^"]+?)"?(?: at the end| at the top| first)?$/.exec(t);
  if (m && !/question/.test(t)) {
    const label = cap(m[1].trim());
    const item = { value: retry ? cur[0]?.value ?? "x" : slug(label), text: label };
    const res = /at the top|first/.test(t) ? [item, ...cur] : [...cur, item];
    return propose(res, `Adds "${label}".`);
  }
  m = /remove (?:the )?(?:choice |option )?"?([^"]+?)"?$/.exec(t);
  if (m) {
    const res = cur.filter(i => lower(txt(i)) !== lower(m![1]) && lower(i.value) !== lower(m![1]));
    return propose(res, `Removes "${m[1]}".`);
  }
  if (/\beu\b|european/.test(t)) {
    const eu = ["Austria", "Belgium", "Bulgaria", "Croatia", "Cyprus", "Czechia", "Denmark", "Estonia", "Finland", "France", "Germany", "Greece", "Hungary", "Ireland", "Italy", "Latvia", "Lithuania", "Luxembourg", "Malta", "Netherlands", "Poland", "Portugal", "Romania", "Slovakia", "Slovenia", "Spain", "Sweden"];
    const codes = ["at", "be", "bg", "hr", "cy", "cz", "dk", "ee", "fi", "fr", "de", "gr", "hu", "ie", "it", "lv", "lt", "lu", "mt", "nl", "pl", "pt", "ro", "sk", "si", "es", "se"];
    return propose(eu.map((c, i) => ({ value: codes[i], text: c })), "The 27 EU member states with ISO codes as values.");
  }
  if (/scale|agree|1 to 5|1-5/.test(t)) {
    const texts = ["Strongly disagree", "Disagree", "Neutral", "Agree", "Strongly agree"];
    return propose(texts.map((x, i) => ({ value: i + 1, text: x })), "A five-point agreement scale with the values 1 to 5.");
  }
  return undefined;
}

function columns(t: string, ctx: any): Call[] | undefined {
  const cur: any[] = (ctx.target.currentValue || []).map((c: any) => ({ ...c }));
  if (/every column required|all columns required|make (?:the )?columns required/.test(t)) return propose(cur.map(c => ({ ...c, isRequired: true })), "Makes every column required.");
  if (/total/.test(t)) {
    const num = cur.filter(c => c.cellType === "text" || /qty|quantity|amount|price|cost/.test(lower(c.name)));
    const expr = num.length >= 2 ? `{row.${num[0].name}} * {row.${num[1].name}}` : num.length === 1 ? `{row.${num[0].name}}` : "0";
    return propose([...cur, { name: "total", title: "Total", cellType: "expression", expression: expr, totalType: "sum" }], "Adds a calculated Total column with a sum in the footer.");
  }
  if (/product|quantity|price/.test(t)) {
    return propose([{ name: "product", title: "Product", cellType: "dropdown", choices: ["Laptop", "Monitor", "Keyboard"] },
      { name: "quantity", title: "Quantity", cellType: "text", inputType: "number", isRequired: true }, { name: "price", title: "Price", cellType: "text", inputType: "number" }], "Columns for product, quantity and price.");
  }
  if (/name|e-?mail|phone|contact/.test(t)) {
    return propose([{ name: "name", title: "Name", cellType: "text", isRequired: true }, { name: "email", title: "E-mail", cellType: "text", inputType: "email" },
      { name: "phone", title: "Phone", cellType: "text", inputType: "tel" }], "Columns for name, e-mail and phone.");
  }
  return undefined;
}

function validators(t: string, ctx: any, retry: boolean): Call[] | undefined {
  const cur: any[] = ctx.target.currentValue || [];
  if (/dutch|netherlands|postcode|zip/.test(t)) {
    const v = { type: "regexvalidator", regex: retry ? "[0-9]{4}" : "^[1-9][0-9]{3} ?[A-Z]{2}$", text: "Enter a Dutch postcode like 1234 AB." };
    return propose([...cur.filter(x => x.type !== "regexvalidator"), v], "Accepts Dutch postcodes: four digits and two capital letters.", { valid: ["1234 AB", "1234AB"], invalid: ["12345", "AB 1234", "0123 AB"] });
  }
  let m = /between (\d+) and (\d+)/.exec(t);
  if (m && !/character/.test(t)) return propose([...cur.filter(x => x.type !== "numericvalidator"), { type: "numericvalidator", minValue: Number(m[1]), maxValue: Number(m[2]), text: `Enter a number from ${m[1]} to ${m[2]}.` }],
    `Accepts numbers from ${m[1]} to ${m[2]}.`, { valid: [m[1], m[2]], invalid: [String(Number(m[1]) - 1), String(Number(m[2]) + 1)] });
  m = /at least (\d+) and at most (\d+) characters/.exec(t);
  if (m) return propose([...cur.filter(x => x.type !== "textvalidator"), { type: "textvalidator", minLength: Number(m[1]), maxLength: Number(m[2]), text: `Write ${m[1]} to ${m[2]} characters.` }],
    `Requires ${m[1]}-${m[2]} characters.`, { valid: ["x".repeat(Number(m[1]))], invalid: ["x".repeat(Math.max(0, Number(m[1]) - 1)), "x".repeat(Number(m[2]) + 1)] });
  if (/e-?mail/.test(t)) return propose([...cur, { type: "emailvalidator", text: "Enter a valid e-mail address." }], "Accepts e-mail addresses only.", { valid: ["ann@example.com"], invalid: ["ann", "ann@"] });
  if (/remove all|no validation|clear/.test(t)) return propose([], "Removes all validators.");
  return undefined;
}

function mask(t: string, ctx: any, retry: boolean): Call[] | undefined {
  if (/phone|tel/.test(t)) return propose({ maskType: "pattern", maskSettings: { pattern: retry ? "999-9999" : "+1 (999) 999-9999" } }, "A US phone number mask.", { valid: ["2125550123", "212 555 0123"], invalid: ["555", "phone"] });
  if (/euro|currency|amount|money|price/.test(t)) return propose({ maskType: "currency", maskSettings: { prefix: "€ ", precision: 2, thousandsSeparator: ".", decimalSeparator: "," } }, "An amount in euros with two decimals.", { valid: ["1234,5", "99"], invalid: ["abc"] });
  if (/date/.test(t)) return propose({ maskType: "datetime", maskSettings: { pattern: "dd/mm/yyyy" } }, "A date in the format dd/mm/yyyy.", { valid: ["31122026", "01/02/2027"], invalid: ["99"] });
  if (/remove|no mask|none/.test(t)) return propose({ maskType: "none", maskSettings: {} }, "Removes the input mask.");
  return undefined;
}

function text(t: string, ctx: any, retry: boolean): Call[] | undefined {
  const cur: any = ctx.target.currentValue || {};
  const loc = ctx.target.locale || "default";
  const now = textOf(cur[loc] ?? cur.default) || ctx.target.name || "";
  const tr = /translat\w* (?:it )?(?:in)?to (.+)$/.exec(t);
  if (tr) {
    const langs = tr[1].split(/\s*(?:,|\band\b)\s*/).map(s => s.trim()).filter(Boolean);
    const res: any = {};
    const missing: string[] = [];
    langs.forEach(l => {
      const lang = (languages as any)[l];
      if (!lang) { missing.push(l); return; }
      res[lang.code] = lang.dict[lower(now)] || `[${lang.code}] ${now}`;
    });
    if (!Object.keys(res).length) return failure("The demo model translates into German or French only.");
    return propose(res, `Translates the text into ${Object.keys(res).join(", ")}; the default text stays.` + (missing.length ? ` (${missing.join(", ")}: not known to the demo model)` : ""));
  }
  if (/shorter|shorten|concise/.test(t)) {
    const short = now.split(/[,.;:(]/)[0].replace(/^(please )?(tell us |let us know )/i, "").trim();
    return propose({ [loc]: cap(short.length < now.length ? short : now.split(" ").slice(0, Math.max(2, Math.ceil(now.split(" ").length / 2))).join(" ")) }, "A shorter text.");
  }
  if (/friendl|warmer|polite/.test(t)) return propose({ [loc]: "Could you tell us: " + now.charAt(0).toLowerCase() + now.slice(1) }, "A friendlier wording.");
  if (/greet|by (?:the )?name|personal/.test(t)) {
    const nameVar = (ctx.variables || []).find((v: any) => /name/i.test(v.name)) || (ctx.variables || [])[0];
    const ref = retry ? "{nme}" : `{${nameVar?.name || "name"}}`;
    return propose({ [loc]: `Nice to meet you, ${ref}! ${now}` }, `Greets the respondent with the answer to ${nameVar?.name}.`);
  }
  if (/asks? for the age|age/.test(t) && /write|title/.test(t)) return propose({ [loc]: "How old are you?" }, "A title that asks for the age.");
  const m = /^(?:write|set|change it to|make it) "?(.+?)"?$/.exec(t);
  if (m && !outside.test(t)) return propose({ [loc]: cap(m[1]) }, "Sets the text.");
  return undefined;
}

function value(t: string, ctx: any): Call[] | undefined {
  const info = ctx.kindInfo || {};
  const choices: any[] = info.choices || [];
  const multiple = /list/.test(info.valueShape || "");
  if (/first choice|first option/.test(t) && choices.length) return propose(multiple ? [choices[0].value] : choices[0].value, `Selects "${choices[0].text}" by default.`);
  if (/correct answer/.test(t) && choices.length) return propose(multiple ? [choices[0].value] : choices[0].value, `"${choices[0].text}" is the correct answer.`);
  const n = /default to (-?\d+(?:\.\d+)?)/.exec(t);
  if (n) return propose(Number(n[1]), `The default is ${n[1]}.`);
  const hit = choices.find(c => t.includes(lower(c.text)) || t.includes(lower(c.value)));
  if (hit) return propose(multiple ? [hit.value] : hit.value, `Selects "${hit.text}" by default.`);
  if (/clear|no default|remove/.test(t)) return propose(null, "Clears the default value.");
  return undefined;
}

function logicItem(t: string, ctx: any): Call[] | undefined {
  const cur = ctx.target.currentValue || { expression: "", actions: [] };
  const vars: any[] = ctx.variables || [];
  const find = (w: string) => vars.find(v => lower(v.name) === lower(w)) || vars.find(v => lower(v.name).includes(lower(w)) || lower(v.title).includes(lower(w)));
  const choiceValue = (v: any, word: string) => {
    const c = (v?.choices || []).find((c: any) => lower(typeof c === "object" ? c.text : c) === lower(word) || lower(typeof c === "object" ? c.value : c) === lower(word));
    return c === undefined ? word : typeof c === "object" ? c.value : c;
  };
  const quote = (x: any) => typeof x === "number" ? String(x) : `'${x}'`;
  if (/also make (?:the questions? |them )?required/.test(t)) {
    const extra = cur.actions.filter((a: any) => a.type === "question_visibility").map((a: any) => ({ type: "question_require", target: a.target }));
    if (!extra.length) return info("This item shows no questions to make required.");
    return propose({ ...cur, actions: [...cur.actions, ...extra] }, "The questions this item shows are also required when it applies.");
  }
  let m = /^show (\w+) (?:when|if) (\w+) is "?([^"]+?)"?$/.exec(t);
  if (m) {
    const q = find(m[2]);
    if (!q) return failure(`No question ${m[2]}.`);
    return propose({ expression: `{${q.name}} = ${quote(choiceValue(q, m[3]))}`, actions: [...cur.actions.filter((a: any) => a.type !== "question_visibility" || lower(a.target) !== lower(m![1])), { type: "question_visibility", target: m[1] }] },
      `Shows ${m[1]} when ${q.name} is "${m[3]}".`);
  }
  m = /^complete the survey (?:early )?(?:when|if) (\w+) is "?([^"]+?)"?$/.exec(t);
  if (m) {
    const q = find(m[1]);
    if (!q) return failure(`No question ${m[1]}.`);
    return propose({ expression: `{${q.name}} = ${quote(choiceValue(q, m[2]))}`, actions: [{ type: "trigger_complete" }] }, `Completes the survey when ${q.name} is "${m[2]}".`);
  }
  return undefined;
}

function fix(kind: string, prev: any, findings: any[], ctx: any): any {
  if (!prev) return undefined;
  const msgs = findings.map(f => f.code).join(" ");
  if (kind === "validators" && /test-failed|bad-regex/.test(msgs)) {
    return { ...prev, value: prev.value.map((v: any) => v.type === "regexvalidator" ? { ...v, regex: "^[1-9][0-9]{3} ?[A-Z]{2}$" } : v), summary: (prev.summary || "") + " (Fixed after the test answers failed.)" };
  }
  if (kind === "mask" && /test-failed/.test(msgs)) return { ...prev, value: { maskType: "pattern", maskSettings: { pattern: "+1 (999) 999-9999" } }, summary: "A US phone number mask (fixed after the test inputs failed)." };
  if (kind === "itemvalues" && /duplicate-value/.test(msgs)) {
    const seen = new Set<string>();
    return { ...prev, value: prev.value.map((i: any) => { let v = slug(textOf(i.text) || String(i.value)); while (seen.has(v)) v += "_2"; seen.add(v); return seen.has(lower(i.value)) && v !== lower(i.value) ? { ...i, value: v } : (seen.add(lower(i.value)), i); }), summary: (prev.summary || "") + " (Fixed a duplicate value.)" };
  }
  if (kind === "text" && /unknown-placeholder/.test(msgs)) {
    const names = (ctx.variables || []).map((v: any) => v.name);
    const res: any = {};
    Object.keys(prev.value).forEach(l => { res[l] = String(prev.value[l]).replace(/\{([^}]+)\}/g, (all: string, n: string) => names.includes(n) ? all : `{${names.find((x: string) => lower(x).includes(lower(n).slice(0, 2))) || names[0]}}`); });
    return { ...prev, value: res, summary: (prev.summary || "") + " (Fixed a misspelled question name.)" };
  }
  return undefined;
}

function explainValue(kind: string, ctx: any): string {
  const v = ctx.target.currentValue;
  switch (kind) {
    case "itemvalues": return `${(v || []).length} choices: ` + (v || []).slice(0, 8).map((i: any) => `"${textOf(i.text) || i.value}" (${i.value})`).join(", ") + ".";
    case "validators": return !v?.length ? "No validators: any answer is accepted." : v.map((x: any) => x.type + (x.regex ? ` /${x.regex}/` : x.minValue !== undefined ? ` ${x.minValue}..${x.maxValue}` : "")).join("; ") + ".";
    case "mask": return v?.maskType === "none" ? "No input mask." : `A ${v.maskType} mask: ${JSON.stringify(v.maskSettings)}.`;
    case "logicItem": return `When ${v.expression}: ` + v.actions.map((a: any) => a.type.replace(/_/g, " ") + (a.target ? " " + a.target : "")).join(", ") + ".";
    case "columns": return (v || []).map((c: any) => `${c.name} (${c.cellType || "default"})`).join(", ") + ".";
    default: return "The value is " + JSON.stringify(v) + ".";
  }
}

// ---------- element ----------
export function answerElement(messages: any[], ctx: any, tools: Array<{ name: string }>): Call[] {
  const { t } = lastRequest(messages);
  const turn = turnOf(messages, requestOf(messages).start);
  const el = ctx.element;
  const json = el.json || {};
  const last = messages[messages.length - 1];
  const prev = [...turn.messages].reverse().find(m => m.role === "assistant");
  const addr = el.address;
  const nested = (j: any): any[] => [...(j.elements || []), ...(j.templateElements || [])].flatMap((e: any) => [e, ...nested(e)]);
  const nestedQuestions = nested(json).filter((e: any) => !["panel"].includes(lower(e.type)));
  if (notAllowed(turn)) return [call("reply", { kind: "refusal", text: "This change is not allowed here." })];
  if (last.role === "tool" && (prev?.toolCalls || []).some((c: Call) => ["add_elements", "update_elements", "move_element", "remove_elements"].includes(c.name))) {
    const results = lastToolResults(messages);
    const restricted = results.filter(r => r?.ok === false && r.error === "RESTRICTED");
    const failed = results.filter(r => r?.ok === false && r.error !== "RESTRICTED" && r.error !== "CANCELLED");
    if (failed.length) return failure("The change failed: " + failed.map(f => f.message).join(" "));
    if (restricted.length) return info(`Done inside ${el.name}. ` + restricted.length + ` change(s) were outside ${el.name} and were not made: use the survey assistant (the toolbar's AI button) for those.`);
    return info("Done.");
  }
  if (offTopic.test(t)) return [call("reply", { kind: "refusal", text: `I can only help with ${el.type} "${el.name}" in this survey.` })];
  if (/explain|what does|what is this/.test(t)) {
    const parts = [`${cap(el.type)} "${el.name}"` + (json.title ? ` titled "${textOf(json.title)}"` : "")];
    if (json.visibleIf) parts.push(`shown when ${json.visibleIf}`);
    if (json.isRequired) parts.push("required");
    if (nestedQuestions.length) parts.push(`contains ${nestedQuestions.map(q => q.name).join(", ")}`);
    return [call("reply", { kind: "explanation", text: parts.join("; ") + "." })];
  }
  const calls: Call[] = [];
  const summary: string[] = [];
  const props: any = {};
  // "make kidName and age required": the names the request gives - nested ones are changed, others are outside the
  // element (the survey assistant's work)
  const said = /make (.+?) (?:required|mandatory)/.exec(t);
  const own = nestedQuestions.map(q => q.name);
  const words = said ? said[1].split(/[^a-z0-9_]+/).filter(w => w && !/^(it|this|that|the|a|an|and|also|question|questions|field|every|all|too)$/.test(w) && w !== lower(el.name)) : [];
  const named = words.map(w => own.find(n => lower(n) === w)).filter((n): n is string => !!n);
  const outside = words.filter(w => !own.some(n => lower(n) === w));
  if (outside.length) summary.push(`${outside.join(", ")} ${outside.length > 1 ? "are" : "is"} outside ${el.name}: the survey assistant (the toolbar's AI button) can change ${outside.length > 1 ? "them" : "it"}.`);
  const nestedAddress = (name: string) => (json.templateElements || []).some((e: any) => e.name === name) ? { kind: "templateElement", container: el.name, name } : { kind: "element", name };
  if (/required/.test(t)) {
    if (named.length) {
      calls.push(call("update_elements", { changes: named.map(n => ({ address: nestedAddress(n), properties: { isRequired: true } })) }));
      summary.push("Made " + named.join(", ") + " required.");
    } else if (outside.length) {
      // only other elements were named
    } else if (/every question|all questions/.test(t) && nestedQuestions.length) {
      calls.push(call("update_elements", { changes: nestedQuestions.map(q => ({ address: { kind: "element", name: q.name }, properties: { isRequired: true } })) }));
      summary.push(`Made every question in ${el.name} required.`);
    } else props.isRequired = true;
  }
  const d = /add (?:a |an )?description(?: "([^"]+)")?/.exec(t);
  if (d) props.description = d[1] ? cap(d[1]) : `Please answer this ${el.type === "panel" ? "section" : "question"} as accurately as you can.`;
  const ti = /(?:set|change) the title to "?([^"]+?)"?$/.exec(t);
  if (ti) props.title = cap(ti[1]);
  if (Object.keys(props).length) {
    calls.unshift(call("update_elements", { changes: [{ address: addr, properties: props }] }));
    summary.unshift(`Changed ${el.name}: ${Object.keys(props).join(", ")}.`);
  }
  const add = /add (?:a |an )?(e-?mail|phone|comment|name) question/.exec(t);
  if (add && (json.type === "panel" || el.address.kind === "page")) {
    const kinds: any = { email: { type: "text", inputType: "email", name: "email", title: "E-mail" }, "e-mail": { type: "text", inputType: "email", name: "email", title: "E-mail" },
      phone: { type: "text", inputType: "tel", name: "phone", title: "Phone" }, comment: { type: "comment", name: "comment", title: "Comment" }, name: { type: "text", name: "fullName", title: "Name" } };
    calls.push(call("add_elements", { parent: addr, elements: [kinds[add[1]]] }));
    summary.push(`Added a ${add[1]} question to ${el.name}.`);
  }
  if (calls.length) return withSkills([...calls, call("reply", { kind: "info", text: summary.join(" ") })], tools, turn);
  if (outside.length) return info(summary.join(" "));
  // translations and the rest: the survey model on a survey that holds only this element
  const pageJson = el.address.kind === "page" ? json : { name: "page", elements: [json] };
  return answerSurvey(messages, { kind: "survey", selection: { name: el.name }, locales: ctx.locales }, tools, { pages: [pageJson] });
}
