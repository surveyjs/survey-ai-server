// The demo model for the survey assistant (contextType "survey"). Like mock.ts it reads only what a real model
// gets - the context's summary of the survey and tool results - and answers through the offered tools, so the client
// really adds, changes, validates, translates and undoes. Like a real model it reads the survey first (get_element of
// the survey and of its pages), loads the skill that brings a write tool it is not offered yet, then writes.
// It understands a fixed phrase set (see README).
// "demo retry" in a request makes the first attempt misspell a name, to show the validation round trip.

type Call = { id: string, name: string, args: any };
type Q = { name: string, title?: string, type: string, valueType?: string, choices?: Array<{ value: any, text: string }>, page: string,
  ref: string, json: any, parent?: string };

let nextId = 1;
const call = (name: string, args: any): Call => ({ id: "mocks_" + (nextId++), name, args });
const lower = (s: any) => String(s ?? "").toLowerCase();
const el = (name: string) => ({ kind: "element", name });
const camel = (words: string) => {
  const parts = lower(words).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w && !["a", "an", "the", "your", "of", "for", "about", "question"].includes(w)).slice(0, 3);
  return parts.map((w, i) => i === 0 ? w : w[0].toUpperCase() + w.slice(1)).join("") || "question";
};
const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;

function choicesOf(json: any): Array<{ value: any, text: string }> | undefined {
  const list = json.choices || (json.cellType ? undefined : undefined);
  if (!Array.isArray(list)) return undefined;
  return list.map((c: any) => typeof c === "object" ? { value: c.value, text: typeof c.text === "string" ? c.text : String(c.value) } : { value: c, text: String(c) });
}
// every question of the JSON, with what the condition builder of mock.ts needs
function questions(survey: any): Q[] {
  const res: Q[] = [];
  const walk = (elements: any[], page: string, parent?: string, prefix?: string) => (elements || []).forEach(e => {
    const type = lower(e.type);
    if (type === "panel") { walk(e.elements, page, e.name, prefix); return; }
    const valueType = type === "checkbox" || type === "tagbox" ? "array" : type === "boolean" ? "boolean" :
      e.inputType === "number" || type === "rating" ? "number" : "string";
    res.push({ name: e.name, title: typeof e.title === "string" ? e.title : e.title?.default, type, valueType, choices: choicesOf(e), page,
      ref: prefix ? `{${prefix}.${e.name}}` : `{${e.name}}`, json: e, parent });
    if (type === "paneldynamic") walk(e.templateElements, page, e.name, "panel");
  });
  (survey.pages || []).forEach((p: any) => walk(p.elements, p.name));
  return res;
}
function findQuestion(qs: Q[], word: string): Q | undefined {
  const w = lower(word).replace(/["'?.,]/g, "").trim();
  if (!w) return undefined;
  return qs.find(q => lower(q.name) === w) || qs.find(q => lower(q.title) === w) ||
    qs.find(q => lower(q.name).includes(w.replace(/\s+/g, ""))) || qs.find(q => w.length > 3 && lower(q.title).includes(w));
}
function quote(v: any) { return typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "\\'")}'`; }

// "is 18 or older", "is Germany", "is employed", "is answered", "selected Dog"
function condition(text: string, qs: Q[], subject?: Q): string | undefined {
  const t = lower(text).trim();
  const parts = t.split(/\s+and\s+/);
  const res: string[] = [];
  for (const part of parts) {
    const m = /^(?:the\s+)?(?:respondent\s+)?(.+?)\s+(?:is|are|was|has|selected|equals|=)\s+(.+)$/.exec(part) || /^(.+?)\s+(.+)$/.exec(part);
    let q = m ? findQuestion(qs, m[1]) : undefined;
    let rest = m ? m[2] : part;
    if (!q) {
      // "18 or older" without a question: the age question
      if (/\d+ or (older|more)|adult|older than/.test(part)) { q = findQuestion(qs, "age"); rest = part; }
      else {
        // a choice text alone ("employed", "Germany"): the question that has it
        const hit = qs.find(x => x.choices?.some(c => part.includes(lower(c.text)) || lower(c.value) === part));
        if (hit) { q = hit; rest = part; }
      }
    }
    if (!q || q === subject) continue;
    const r = lower(rest);
    const num = /(\d+)\s*(or older|or more|\+)|at least (\d+)/.exec(r);
    const cmp = /(above|over|more than|greater than|older than|below|under|less than|younger than)\s+(\d+)/.exec(r);
    if (num) { res.push(`${q.ref} >= ${num[1] || num[3]}`); continue; }
    if (cmp) { res.push(`${q.ref} ${/above|over|more|greater|older/.test(cmp[1]) ? ">" : "<"} ${cmp[2]}`); continue; }
    if (/answered|not empty|filled/.test(r)) { res.push(`${q.ref} notempty`); continue; }
    if (/^(yes|true|checked)\b/.test(r)) { res.push(`${q.ref} = true`); continue; }
    if (/^(no|false)\b/.test(r)) { res.push(`${q.ref} = false`); continue; }
    const hits = (q.choices || []).filter(c => r.includes(lower(c.text)) || r.includes(lower(c.value)));
    if (hits.length > 0) {
      const negate = /\bnot\b|\bunless\b/.test(r);
      if (q.valueType === "array") res.push(`${q.ref} ${negate ? "notcontains" : hits.length > 1 ? "anyof" : "contains"} ${hits.length > 1 && !negate ? "[" + hits.map(h => quote(h.value)).join(", ") + "]" : quote(hits[0].value)}`);
      else res.push(hits.length > 1 ? `${q.ref} anyof [${hits.map(h => quote(h.value)).join(", ")}]` : `${q.ref} ${negate ? "!=" : "="} ${quote(hits[0].value)}`);
      continue;
    }
    const n = /^(\d+)$/.exec(r);
    if (n) res.push(`${q.ref} = ${n[1]}`);
  }
  return res.length > 0 ? res.join(" and ") : undefined;
}

// a new question from a description: "e-mail", "rating about overall satisfaction", "dropdown called size with options S, M, L"
function newQuestion(desc: string, taken: Set<string>): any {
  const d = lower(desc).trim();
  const titleMatch = /(?:about|asking(?: for)?|for|titled|called|named)\s+"?([^"]+?)"?(?:\s+with\s+|$)/.exec(d);
  const optionsMatch = /with (?:the )?(?:options|choices)\s+(.+)$/.exec(d);
  const options = optionsMatch ? optionsMatch[1].split(/\s*(?:,|\band\b|\bor\b)\s*/).map(s => s.replace(/["']/g, "").trim()).filter(Boolean) : undefined;
  let json: any;
  if (/e-?mail/.test(d)) json = { type: "text", inputType: "email", title: "E-mail address", name: "email", validators: [{ type: "email" }] };
  else if (/phone/.test(d)) json = { type: "text", inputType: "tel", title: "Phone number", name: "phone" };
  else if (/\bdate\b|birthday/.test(d)) json = { type: "text", inputType: "date", title: "Date", name: "date" };
  else if (/rating|satisf|scale|nps|recommend/.test(d)) json = { type: "rating", title: "How satisfied are you overall?", name: "satisfaction", rateMin: 1, rateMax: 5, minRateDescription: "Not satisfied", maxRateDescription: "Very satisfied" };
  else if (/yes\/no|yes or no|boolean|consent|agree/.test(d)) json = { type: "boolean", title: "Do you agree?", name: "agree" };
  else if (/comment|feedback|long|suggestion/.test(d)) json = { type: "comment", title: "Any feedback?", name: "feedback" };
  else if (/dropdown|select one|single choice|radio/.test(d) || options && !/checkbox|several|multiple/.test(d)) json = { type: /dropdown/.test(d) ? "dropdown" : "radiogroup", title: "Choose one", name: "choice" };
  else if (/checkbox|several|multiple/.test(d)) json = { type: "checkbox", title: "Choose all that apply", name: "choices" };
  else if (/number|amount|how many|count/.test(d)) json = { type: "text", inputType: "number", title: "Number", name: "number" };
  else if (/\bname\b/.test(d)) json = { type: "text", title: "Your name", name: "fullName" };
  else json = { type: "text", title: cap(desc.trim()), name: camel(desc) };
  if (titleMatch && !/e-?mail|phone/.test(d)) {
    json.title = cap(titleMatch[1].trim());
    if (/rating|satisf/.test(d)) json.title = `How satisfied are you with ${titleMatch[1].trim().replace(/^(the |your )?(overall )?satisfaction( with)?\s*/, "") || "us"}?`.replace(/with us\?$/, "overall?");
    json.name = camel(titleMatch[1]);
  }
  if (options && /radiogroup|dropdown|checkbox/.test(json.type)) json.choices = options.map(o => ({ value: camel(o), text: cap(o) }));
  else if (/radiogroup|dropdown|checkbox/.test(json.type)) json.choices = [{ value: "item1", text: "Option 1" }, { value: "item2", text: "Option 2" }, { value: "item3", text: "Option 3" }];
  let name = json.name, i = 2;
  while (taken.has(lower(name))) name = json.name + (i++);
  json.name = name;
  taken.add(lower(name));
  return json;
}

const de: Record<string, string> = {
  "household survey": "Haushaltsumfrage", "about you": "Über Sie", "household": "Haushalt", "date of birth": "Geburtsdatum",
  "your age": "Ihr Alter", "country of residence": "Wohnsitzland", "employment status": "Beschäftigungsstatus",
  "your annual income": "Ihr Jahreseinkommen", "total household income": "Gesamteinkommen des Haushalts",
  "do you have children?": "Haben Sie Kinder?", "children": "Kinder", "name": "Name", "age": "Alter", "school": "Schule",
  "activities": "Aktivitäten", "monthly expenses": "Monatliche Ausgaben", "which pets do you have?": "Welche Haustiere haben Sie?",
  "tell us about your pets": "Erzählen Sie uns von Ihren Haustieren", "total monthly expenses": "Monatliche Gesamtausgaben",
  "anything else?": "Sonst noch etwas?", "united states": "Vereinigte Staaten", "germany": "Deutschland", "france": "Frankreich",
  "italy": "Italien", "spain": "Spanien", "other": "Andere", "employed": "Angestellt", "self-employed": "Selbstständig",
  "student": "Student/in", "retired": "Im Ruhestand", "not employed": "Nicht beschäftigt", "dog": "Hund", "cat": "Katze",
  "fish": "Fisch", "none": "Keine", "sports": "Sport", "music": "Musik", "art": "Kunst",
  "expenses as a share of the monthly household income, %": "Ausgaben in % des monatlichen Haushaltseinkommens",
  "e-mail address": "E-Mail-Adresse", "child #{panelindex}": "Kind #{panelIndex}",
};
const fr: Record<string, string> = {
  "household survey": "Enquête sur le ménage", "about you": "À propos de vous", "household": "Ménage", "your age": "Votre âge",
  "country of residence": "Pays de résidence", "employment status": "Situation professionnelle", "children": "Enfants",
  "germany": "Allemagne", "france": "France", "united states": "États-Unis", "italy": "Italie", "spain": "Espagne", "other": "Autre",
  "anything else?": "Autre chose ?", "do you have children?": "Avez-vous des enfants ?", "date of birth": "Date de naissance",
};
const languages: Record<string, { code: string, dict: Record<string, string> }> = {
  german: { code: "de", dict: de }, deutsch: { code: "de", dict: de }, french: { code: "fr", dict: fr },
  spanish: { code: "es", dict: {} }, italian: { code: "it", dict: {} },
};

function translate(survey: any, lang: { code: string, dict: Record<string, string> }): Array<{ address: any, properties: any }> {
  const tr = (text: any) => typeof text !== "string" ? undefined : lang.dict[lower(text)] || `[${lang.code}] ${text}`;
  const textOf = (v: any) => typeof v === "string" ? v : v && typeof v === "object" ? v.default || v.en || Object.values(v)[0] : undefined;
  const changes: Array<{ address: any, properties: any }> = [];
  const props: any = {};
  if (survey.title) props.title = tr(textOf(survey.title));
  if (survey.description) props.description = tr(textOf(survey.description));
  if (Object.keys(props).length) changes.push({ address: { kind: "survey" }, properties: props });
  const walk = (elements: any[], container?: string) => (elements || []).forEach(e => {
    const p: any = {};
    p.title = tr(textOf(e.title) || e.name);
    if (e.description) p.description = tr(textOf(e.description));
    if (e.templateTitle) p.templateTitle = tr(textOf(e.templateTitle));
    const choices = choicesOf(e);
    if (choices) p.choices = choices.map(c => ({ value: c.value, text: tr(c.text) }));
    changes.push({ address: container ? { kind: "templateElement", container, name: e.name } : el(e.name), properties: p });
    if (lower(e.type) === "panel") walk(e.elements, container);
    if (lower(e.type) === "paneldynamic") walk(e.templateElements, e.name);
  });
  (survey.pages || []).forEach((page: any) => {
    if (page.title) changes.push({ address: { kind: "page", name: page.name }, properties: { title: tr(textOf(page.title)) } });
    walk(page.elements);
  });
  return changes;
}

function explainLogic(survey: any, qs: Q[], only?: Q): string {
  const label = (q: any) => q.title ? `"${q.title}"` : q.name;
  const words = (expr: string) => {
    let s = String(expr);
    for (const q of qs) s = s.split(q.ref).join(label(q)).split(`{${q.name}}`).join(label(q));
    return s.replace(/>=/g, "is at least").replace(/<=/g, "is at most").replace(/ notempty/g, " is answered").replace(/ anyof /g, " is one of ")
      .replace(/ notcontains /g, " does not include ").replace(/ contains /g, " includes ").replace(/ != /g, " is not ").replace(/ = /g, " is ");
  };
  const lines: string[] = [];
  const add = (q: Q) => {
    const j = q.json;
    if (j.visibleIf) lines.push(`${label(q)} is shown when ${words(j.visibleIf)}.`);
    if (j.enableIf) lines.push(`${label(q)} can be answered when ${words(j.enableIf)}.`);
    if (j.requiredIf) lines.push(`${label(q)} is required when ${words(j.requiredIf)}.`);
    if (j.defaultValueExpression) lines.push(`${label(q)} is pre-filled with ${words(j.defaultValueExpression)}.`);
    if (j.expression) lines.push(`${label(q)} is calculated as ${words(j.expression)}.`);
    (j.validators || []).filter((v: any) => v.type === "expression").forEach((v: any) => lines.push(`${label(q)} is checked: ${words(v.expression)}.`));
    (j.columns || []).filter((c: any) => c.enableIf || c.visibleIf).forEach((c: any) => lines.push(`In ${label(q)}, the ${c.name} column ${c.enableIf ? "can be edited when " + words(c.enableIf) : "is shown when " + words(c.visibleIf)}.`));
  };
  if (only) {
    add(only);
    if (!only.json.visibleIf && only.parent) lines.push(`It is inside ${only.parent}; check that element's condition.`);
    return lines.length ? lines.join(" ") : `${label(only)} has no conditions; it is always shown.`;
  }
  qs.forEach(add);
  (survey.calculatedValues || []).forEach((c: any) => lines.push(`The calculated value ${c.name} is ${words(c.expression)}.`));
  (survey.triggers || []).forEach((t: any) => lines.push(`A ${t.type} trigger runs when ${words(t.expression)}.`));
  (survey.completedHtmlOnCondition || []).forEach((c: any) => lines.push(`A different thank-you text is shown when ${words(c.expression)}.`));
  const text = lines.join(" ");
  return !lines.length ? "This survey has no logic yet: every question is always shown." : text.length <= 2900 ? text : text.substring(0, 2890) + "...";
}

const hints = 'Try: "add an e-mail question after age", "add a page Contact with name, email and phone", "make income required", ' +
  '"show petDetails only if pets is Dog", "remove comments", "move comments after country", "rename kidName to childName", ' +
  '"complete the survey early if country is Other", "translate the survey into German", "explain the logic of this survey".';

// Plans the writes for one request; undefined when the demo model does not understand it.
function plan(text: string, ctx: any, demoError: boolean): { calls: Call[], summary: string } | { reply: Call } | undefined {
  const survey = ctx.survey?.json || { pages: [] };
  const qs = questions(survey);
  const taken = new Set(qs.map(q => lower(q.name)));
  const t = lower(text).trim().replace(/[.!]+$/, "");
  const sel = ctx.selection?.name ? qs.find(q => q.name === ctx.selection.name) : undefined;
  const subject = (word: string) => /^(it|this|this question|the selected question)$/.test(lower(word).trim()) ? sel : findQuestion(qs, word);
  let m: RegExpExecArray | null;

  if ((m = /translate (?:the )?(?:survey |texts |everything )?(?:in)?to (\w+)/.exec(t))) {
    const lang = languages[m[1]];
    if (!lang) return { reply: call("reply", { kind: "failure", text: `The demo model can translate into German or French only.` }) };
    const changes = translate(survey, lang);
    const calls: Call[] = [];
    for (let i = 0; i < changes.length; i += 40) calls.push(call("update_elements", { locale: lang.code, changes: changes.slice(i, i + 40) }));
    return { calls, summary: `Translated ${changes.length} elements into ${cap(m[1])} (locale "${lang.code}"). The demo model uses a small dictionary; texts it does not know are marked [${lang.code}].` };
  }
  if ((m = /^(?:create|build|make) (?:a |an )?(.+?) survey/.exec(t))) {
    const topic = m[1];
    const page = { type: "page", name: "feedback", title: cap(topic) + " survey", elements: [
      { type: "rating", name: "overallSatisfaction", title: "How satisfied are you overall?", rateMin: 1, rateMax: 5 },
      { type: "radiogroup", name: "recommend", title: "Would you recommend us to a friend?", choices: [{ value: "yes", text: "Yes" }, { value: "maybe", text: "Maybe" }, { value: "no", text: "No" }] },
      { type: "comment", name: "whyNot", title: "What should we improve?", visibleIf: "{recommend} anyof ['maybe', 'no']" },
      { type: "checkbox", name: "liked", title: "What did you like?", choices: [{ value: "quality", text: "Quality" }, { value: "price", text: "Price" }, { value: "service", text: "Service" }] },
      { type: "text", name: "contactEmail", title: "Your e-mail (optional)", inputType: "email" },
    ].filter(e => !taken.has(lower(e.name))) };
    return { calls: [call("add_elements", { parent: { kind: "survey" }, elements: [page] })], summary: `Added the page "${page.title}" with ${page.elements.length} questions; "What should we improve?" appears for "Maybe" and "No".` };
  }
  if ((m = /^add (?:a |an |new )?page (?:called |named |titled )?"?([^"]+?)"?(?: with (.+))?$/.exec(t))) {
    const title = cap(m[1].trim());
    const items = m[2] ? m[2].split(/\s*(?:,|\band\b)\s*/).filter(Boolean) : [];
    const elements = items.map(i => newQuestion(i, taken));
    let name = camel(title), n = 2;
    while ((survey.pages || []).some((p: any) => lower(p.name) === lower(name))) name = camel(title) + (n++);
    return { calls: [call("add_elements", { parent: { kind: "survey" }, elements: [{ type: "page", name, title, elements }] })],
      summary: `Added the page "${title}"${elements.length ? " with " + elements.map((e: any) => e.title).join(", ") : ""}.` };
  }
  if ((m = /^add (?:a |an |new )?(.+?)(?: question)?(?: (after|before) (\w+)| (?:to|on) (?:the )?(?:page )?"?([\w ]+?)"?(?: page)?)?$/.exec(t)) && !/\bpage\b/.test(m[1])) {
    const json = newQuestion(m[1], taken);
    let parent: any, index: number | undefined;
    const anchor = m[3] ? subject(m[3]) : undefined;
    if (anchor && !anchor.ref.startsWith("{panel")) {
      const page = (survey.pages || []).find((p: any) => p.name === anchor.page);
      const top = page.elements.findIndex((e: any) => e.name === anchor.name);
      parent = anchor.parent && !page.elements.some((e: any) => e.name === anchor.name) ? el(anchor.parent) : { kind: "page", name: anchor.page };
      index = top > -1 ? top + (m[2] === "after" ? 1 : 0) : undefined;
    } else if (m[4]) {
      const word = lower(m[4]).replace(/^(first|1st)$/, "1").replace(/^(last)$/, "-1");
      const pages = survey.pages || [];
      const page = word === "1" ? pages[0] : word === "-1" ? pages[pages.length - 1] : pages.find((p: any) => lower(p.name) === word || lower(p.title) === word);
      if (page) parent = { kind: "page", name: page.name };
    }
    if (!parent) parent = sel ? { kind: "page", name: sel.page } : { kind: "page", name: survey.pages?.[survey.pages.length - 1]?.name || "page1" };
    if (!survey.pages?.length) return { calls: [call("add_elements", { parent: { kind: "survey" }, elements: [{ type: "page", name: "page1", elements: [json] }] })], summary: `Added the question "${json.title}".` };
    if (sel && !anchor && !m[4]) {
      const page = survey.pages.find((p: any) => p.name === sel.page);
      const i = page.elements.findIndex((e: any) => e.name === sel.name);
      if (i > -1) index = i + 1;
    }
    const calls = [call("add_elements", { parent, index, elements: [json] }), call("select_element", { address: el(json.name) })];
    return { calls, summary: `Added the question "${json.title}" (${json.type}${json.inputType ? ", " + json.inputType : ""})${anchor ? " " + m[2] + " " + (anchor.title || anchor.name) : ""}.` };
  }
  if ((m = /^(?:delete|remove) (?:the )?(?:question |page |panel )?"?(.+?)"?(?: question)?$/.exec(t))) {
    const q = subject(m[1]);
    const page = !q ? (survey.pages || []).find((p: any) => lower(p.name) === lower(m![1]) || lower(p.title) === lower(m![1])) : undefined;
    if (!q && !page) return undefined;
    const address = page ? { kind: "page", name: page.name } : q!.ref.startsWith("{panel") ? { kind: "templateElement", container: q!.parent, name: q!.name } : el(q!.name);
    return { calls: [call("remove_elements", { addresses: [address] })], summary: `Removed ${page ? "the page" : "the question"} "${page ? page.title || page.name : q!.title || q!.name}".` };
  }
  if ((m = /^make (?:all (?:the )?questions on (?:the )?(?:page )?"?(.+?)"?(?: page)?|(.+?)) (required|mandatory|optional)$/.exec(t))) {
    const required = m[3] !== "optional";
    let targets: Q[];
    if (m[1]) {
      const page = (survey.pages || []).find((p: any) => lower(p.name) === lower(m![1]) || lower(p.title) === lower(m![1]) || (m![1] === "first" && p === survey.pages[0]));
      if (!page) return undefined;
      targets = qs.filter(q => q.page === page.name && !q.ref.startsWith("{panel") && !["expression", "html", "paneldynamic", "matrixdynamic"].includes(q.type));
    } else {
      targets = m[2].split(/\s*(?:,|\band\b)\s*/).map(w => subject(w)).filter((x): x is Q => !!x);
    }
    if (!targets.length) return undefined;
    return { calls: [call("update_elements", { changes: targets.map(q => ({ address: el(q.name), properties: { isRequired: required } })) })],
      summary: `Made ${targets.length === 1 ? `"${targets[0].title || targets[0].name}"` : targets.length + " questions"} ${required ? "required" : "optional"}.` };
  }
  if ((m = /^rename (\w+) to (\w+)$/.exec(t))) {
    const q = subject(m[1]);
    if (!q) return undefined;
    const newName = (/rename \w+ to (\w+)/i.exec(text) || [])[1] || m[2];
    const address = q.ref.startsWith("{panel") ? { kind: "templateElement", container: q.parent, name: q.name } : el(q.name);
    return { calls: [call("update_elements", { changes: [{ address, properties: { name: newName } }] })], summary: `Renamed ${q.name} to ${newName}; Survey Creator updated the conditions that use it.` };
  }
  if ((m = /^(?:change|set) the title of (\w+) to "?(.+?)"?$/.exec(t))) {
    const q = subject(m[1]);
    if (!q) return undefined;
    const title = (/to "?(.+?)"?$/i.exec(text) || [])[1] || m[2];
    return { calls: [call("update_elements", { changes: [{ address: el(q.name), properties: { title } }] })], summary: `Changed the title of ${q.name}.` };
  }
  if ((m = /^move (\w+) (after|before) (\w+)$/.exec(t))) {
    const q = subject(m[1]), anchor = subject(m[3]);
    if (!q || !anchor) return undefined;
    const page = (survey.pages || []).find((p: any) => p.name === anchor.page);
    const others = page.elements.filter((e: any) => e.name !== q.name);
    const i = others.findIndex((e: any) => e.name === anchor.name);
    return { calls: [call("move_element", { address: el(q.name), parent: { kind: "page", name: page.name }, index: i + (m[2] === "after" ? 1 : 0) })],
      summary: `Moved "${q.title || q.name}" ${m[2]} "${anchor.title || anchor.name}".` };
  }
  if ((m = /^(show|display|hide|require|enable) (?:the question )?(.+?) (?:only )?(?:if|when|unless) (.+)$/.exec(t))) {
    const q = subject(m[2]);
    if (!q) return undefined;
    let cond = condition(m[3], qs, q);
    if (!cond) return undefined;
    if (/unless/.test(t) || m[1] === "hide") cond = `!(${cond})`.replace(/^!\((\{[^}]+\}) = (.+)\)$/, "$1 != $2");
    if (demoError) cond = cond.replace(/\{([a-z]+)([a-z])\}/i, "{$1}");
    const property = m[1] === "require" ? "requiredIf" : m[1] === "enable" ? "enableIf" : "visibleIf";
    const address = q.ref.startsWith("{panel") ? { kind: "templateElement", container: q.parent, name: q.name } : el(q.name);
    return { calls: [call("update_elements", { changes: [{ address, properties: { [property]: cond } }] })], summary: `${q.title || q.name}: ${property} = ${cond}` };
  }
  if ((m = /^(?:complete|end|finish) the survey (?:early )?(?:if|when) (.+)$/.exec(t))) {
    const cond = condition(m[1], qs);
    if (!cond) return undefined;
    const triggers = [...(survey.triggers || []), { type: "complete", expression: cond }];
    return { calls: [call("update_elements", { changes: [{ address: { kind: "survey" }, properties: { triggers } }] })], summary: `Added a trigger that completes the survey when ${cond}.` };
  }
  return undefined;
}

function data(content: string): any {
  const m = /<survey_data>\n([\s\S]*)\n<\/survey_data>/.exec(content);
  try { return m ? JSON.parse(m[1]) : undefined; } catch { return undefined; }
}

type Message = { role: string, content?: string, toolCalls?: any[], toolCallId?: string };
type Turn = { calls: Array<{ name: string, args: any, result: any }>, messages: Message[] };
const writeTools = ["add_elements", "update_elements", "move_element", "remove_elements", "set_property"];
const refused = () => [call("reply", { kind: "refusal", text: "This change is not allowed here." })];

// The author's request: the text of the last message of the author (the question asked about, for an answer to
// ask_user) and where it starts in the history.
export function requestOf(messages: Message[]): { text: string, start: number } {
  const users = messages.map((m, i) => ({ i, d: m.role === "user" ? data(m.content || "") : undefined })).filter(u => u.d && typeof u.d.text === "string");
  const last = users[users.length - 1];
  if (!last) return { text: "", start: messages.length };
  const asked = last.d.answerTo ? users.filter(u => !u.d.answerTo).pop() : undefined;
  return { text: String(asked?.d?.text || last.d.text || ""), start: last.i };
}
// What happened since the author's request: the calls with their results (an instruction file for a load), and the
// messages, a retry of the step core among them.
export function turnOf(messages: Message[], start: number): Turn {
  const asked: Record<string, any> = {};
  const res: Turn = { calls: [], messages: messages.slice(start + 1) };
  res.messages.forEach(m => {
    if (m.role === "assistant") (m.toolCalls || []).forEach(c => { asked[c.id] = c; });
    const c = m.role === "tool" ? asked[m.toolCallId || ""] : undefined;
    if (c) res.calls.push({ name: c.name, args: c.args || {}, result: c.name === "load_instructions" ? m.content : data(m.content || "") });
  });
  return res;
}
// The skill that brings a write tool (the survey and element contexts of survey-creator-core).
function skillOf(c: Call): string | undefined {
  if (c.name === "update_elements") {
    if (c.args?.locale) return "translate";
    const logic = /If$|^triggers$|^calculatedValues$|expression|completedHtmlOnCondition/i;
    return (c.args?.changes || []).some((ch: any) => Object.keys(ch.properties || {}).some(k => logic.test(k))) ? "logic" : "change";
  }
  return ({ add_elements: "add", move_element: "move-remove", remove_elements: "move-remove" } as Record<string, string>)[c.name];
}
// The planned calls when their tools are offered. Otherwise the skills that bring them, loaded first (the step core
// answers the load and calls the model again, now with those tools). A tool still not offered once its skill is
// loaded is not allowed by the request's restrictions. select_element only follows a write: left out when not offered.
export function withSkills(calls: Call[], tools: Array<{ name: string }>, turn: Turn): Call[] {
  const offered = (tools || []).map(x => x.name);
  const missing = calls.filter(c => offered.indexOf(c.name) < 0 && c.name !== "select_element");
  if (missing.length === 0) return calls.filter(c => offered.indexOf(c.name) > -1);
  const loaded = turn.calls.filter(x => x.name === "load_instructions").map(x => x.args.name);
  const skills = missing.map(skillOf).filter((s, i, all): s is string => !!s && all.indexOf(s) === i && loaded.indexOf(s) < 0);
  if (skills.length > 0 && offered.indexOf("load_instructions") > -1) return skills.map(name => call("load_instructions", { name }));
  return refused();
}
// The step core retried after it discarded calls of tools the request's restrictions do not allow.
export function notAllowed(turn: Turn): boolean {
  return turn.messages.some(m => m.role === "user" && /not_allowed/.test(m.content || ""));
}

// The survey as this request read it: the survey's own properties and its pages (get_element), in the order read.
function surveyRead(turn: Turn): any | undefined {
  const reads = turn.calls.filter(x => x.name === "get_element" && x.result?.ok);
  const own = reads.find(x => x.args.address?.kind === "survey");
  const pages = reads.filter(x => x.args.address?.kind === "page").map(x => ({ name: x.result.data.name, ...x.result.data.json }));
  return own || pages.length ? { ...(own?.result.data.json || {}), pages } : undefined;
}
// The reads: the survey's own properties (title, triggers, calculated values) and every page the summary names, as
// many as one step's calls allow.
function readSurvey(ctx: any): Call[] {
  const pages = (ctx.survey?.pages || []).slice(0, 11);
  return [call("get_element", { address: { kind: "survey" } }),
    ...pages.map((p: any) => call("get_element", { address: { kind: "page", name: p.name } }))];
}

// survey: the survey to work on - read by this request, or given (the element assistant's element as a survey)
export function answerSurvey(messages: Message[], ctx: any, tools: Array<{ name: string }>, given?: any): Call[] {
  const request = requestOf(messages);
  const turn = turnOf(messages, request.start);
  const text = request.text;
  const t = lower(text);
  const demoRetry = t.includes("demo retry");
  const clean = text.replace(/\s*\(?demo retry\)?\s*/i, " ").trim();
  const last = messages[messages.length - 1];
  const prev = [...turn.messages].reverse().find(m => m.role === "assistant");

  if (notAllowed(turn)) return refused();
  if (turn.calls.length === 0 && /letter|essay|poem|joke|recipe|weather|story|write code|javascript|python/.test(t)) {
    return [call("reply", { kind: "refusal", text: 'I can only help with this survey: questions, logic, texts and translations. For example: "add an e-mail question to the first page".' })];
  }
  const survey = given || surveyRead(turn);
  if (!survey) return readSurvey(ctx);
  const surveyCtx = { ...ctx, survey: { json: survey } };

  // the writes came back
  if (last.role === "tool" && (prev?.toolCalls || []).some((c: Call) => writeTools.indexOf(c.name) > -1)) {
    const results: any[] = [];
    for (let i = messages.length - 1; i >= 0 && messages[i].role === "tool"; i--) results.push(data(messages[i].content || ""));
    const failed = results.filter(r => r && r.ok === false && r.error !== "CANCELLED");
    if (failed.some(r => r.error === "RESTRICTED")) return refused();
    if (failed.length > 0) {
      const again = plan(clean, surveyCtx, false);
      if (again && "calls" in again && !demoRetry) return [call("reply", { kind: "failure", text: "The change failed: " + failed.map(f => f.message + " " + JSON.stringify(f.details?.problems || f.details?.failed || "")).join(" ").slice(0, 900) })];
      if (again && "calls" in again) return withSkills([...again.calls, call("reply", { kind: "info", text: again.summary + " (Fixed after the validation reported a misspelled name.)" })], tools, turn);
      return [call("reply", { kind: "failure", text: "The change failed: " + failed.map(f => f.message).join(" ") })];
    }
    return [call("reply", { kind: "info", text: "Done." })];
  }

  if (/explain|what does|how does|why is \w+ (hidden|not shown|invisible)|describe the logic/.test(t)) {
    // the logic skill tells how to explain; it brings get_expression_context
    const logicLoaded = turn.calls.some(x => x.name === "load_instructions" && x.args.name === "logic") || (tools || []).some(x => x.name === "get_expression_context");
    if (!logicLoaded && (tools || []).some(x => x.name === "load_instructions")) return [call("load_instructions", { name: "logic" })];
    const qs = questions(survey);
    const why = /why is (\w+) (?:hidden|not shown|invisible)/.exec(lower(clean));
    return [call("reply", { kind: "explanation", text: explainLogic(survey, qs, why ? findQuestion(qs, why[1]) : undefined) })];
  }
  const p = plan(clean, surveyCtx, demoRetry);
  if (!p) return [call("reply", { kind: "failure", text: "The demo model did not understand this request. " + hints })];
  if ("reply" in p) return [p.reply];
  return withSkills([...p.calls, call("reply", { kind: "info", text: p.summary })], tools, turn);
}

// shared with mock-property.ts
export { languages, questions, findQuestion, data };
