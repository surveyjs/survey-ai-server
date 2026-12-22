# The SurveyJS AI protocol 1.0

The protocol between a SurveyJS client - a Filter Control of SurveyJS Form Library (`survey-core/ai`, `SurveyAIPlugin`)
or the AI plugin of Survey Creator (`survey-creator-core/ai`, `CreatorAIPlugin`) - and an AI server such as
`survey-ai-server`. The server builds every prompt from the prompts of the libraries (§8.5); a client sends only the
user's text, its context, what the application allows and the conversation so far. A client can also build the prompt
itself (§11). The wire types are those of `survey-core/ai` (`src/plugins/ai/protocol/types.ts`).

## 1. Roles

- **Client**: collects the context (the survey, a property, the fields of a filter), runs the tools the model calls
  (reads, proposals, changes), checks every proposed value and shows the result. It keeps the conversation.
- **Server**: stateless. For one step it builds the system prompt from the prompts of the libraries (§8.5), sends the
  history to a model with the tools of the context, checks the model's calls (§9.5) and streams them back, signed (§9.2).
- **Model provider**: any LLM with tool calling, behind the server.

## 2. A step

`POST <serviceUrl>/step`, `Content-Type: application/json`. A *request* - one user message and everything it leads
to - is a series of steps: the client runs the tool calls of a step and sends their results in the next one.

```json
{
  "protocol": "1.0",
  "client": { "name": "survey-creator", "version": "3.3.1" },
  "contextType": "expression",
  "mode": "propose",
  "requestId": "r-…", "conversationId": "c-…", "step": 0,
  "locale": { "ui": "en", "editing": "" },
  "messages": []
}
```

- `protocol`: `MAJOR.MINOR` of this document (§8).
- `client.name` is required, `client.version` optional: for logs and diagnostics, never a gate.
- `contextType`: one of §4.
- `mode`: `propose` - a write is a proposal the user accepts or rejects; `apply` - a write changes the survey at once
  (undoable).
- `requestId` is new for each user message, `conversationId` lives as long as the chat, `step` counts the steps of a
  request from 0.
- `locale.ui`: the language of replies and questions; `locale.editing`: the language of the texts being edited.

The answer is a `text/event-stream` (§2.1), or JSON with an HTTP status for an error before the step starts (§7).

### 2.1 Events

| Event | Data | Meaning |
|---|---|---|
| `status` | `{ phase }` | `thinking`, `loading_instructions` |
| `tool_call` | `{ call }` | a call the client runs |
| `ask_user` | `{ call }` | a question to the user; ends the request |
| `reply` | `{ call }` | text for the user |
| `assistant` | `{ message }` | the signed assistant turn: the client stores it in the history untouched |
| `error` | `{ error: { code, message } }` | the step failed (§7) |
| `done` | `{ usage?, stepsLeft }` | the last event of every step |

## 3. Messages

- user: `{ role: "user", text, context?, restrictions?, answerTo? }`. The message that starts a request carries the
  `context` (§4); the server reads only the newest one in full. `answerTo: { toolCallId, optionId? }` answers an
  `ask_user`.
- assistant: `{ role: "assistant", toolCalls, loadedInstructions?, sig }`, as the server sent it (§9.2).
- tool: `{ role: "tool", toolCallId, name, result }`; `result` is `{ ok: true, data }` or
  `{ ok: false, error, message, details? }` with `error` one of `NOT_FOUND`, `AMBIGUOUS`, `RESTRICTED`, `INVALID_ARGS`,
  `INVALID_VALUE`, `CANCELLED`. At most 16384 bytes of JSON; a client cuts a longer one.

The history ends with a user or a tool message. Every call of an assistant turn the client ran gets a result; the
server answers `ask_user` and `reply` itself.

## 4. Context types

| contextType | Client | The context | Write tools |
|---|---|---|---|
| `expression` | Survey Creator | the property being edited (`target`), variables, scopes, functions, examples | `set_property` |
| `property` | Survey Creator | the property, its kind (`propertyKind`) and value | `propose_value` |
| `element` | Survey Creator | one element: its JSON within the context budget (`omitted` names the properties left out), the survey's title and counts | `add_elements`, `update_elements`, `remove_elements`, `move_element` |
| `survey` | Survey Creator | a summary: the title, the page and question counts, the pages (`name`, `questions`; at most 30, `pagesOmitted`), the selection | as `element` |
| `filter` | Filter Control; Survey Creator for a preset's expression | `kind: "filter"`, `currentValue`, `fields` (`name`, `title`, `valueType`, `editor`, `operators`, `choices`), `list` (a bound control's records), `locales.survey`, `truncated` | `propose_filter` |

`context.instructions`: the application's instructions for this context (§9.7).

The `survey` and `element` contexts do not carry the survey's JSON, which can be of any size: the model reads what a
request needs with the read tools (§5), each result within the context budget of the client (`contextTokens` of
`CreatorAIPlugin`).

## 5. Tools

A tool schema (`tools/<version>/<name>.json`): `name`, `description`, `side` (`client` or `server`), `kind`, `modes`,
`contextTypes`, `inputSchema` (a JSON Schema subset: `type`, `enum`, `properties`, `required`,
`additionalProperties: false`, `items`, `maxItems`, `maxLength`, `minimum`, `maximum`), `caps`, `parseArg` for a
tool whose argument is an expression (§9.5), and `operation` for a write tool: the operation of the restrictions it
performs (`addElement`, `removeElement`, `moveElement`, `setProperty`, `select`; §6).

- Client tools run in the client. Reads (`get_outline`, `get_element`, `search_elements`, `list_questions`,
  `get_property_schema`, `get_expression_context`) return data; `select_element` moves the selection; write tools
  propose or change (§4). `get_element` returns an element's JSON within the context budget and names the properties
  left out in `omitted`; its `properties` reads only those. `get_outline` without `page` lists the pages and
  elements with their logic. `get_outline({ page, from? })` lists one page on every level of nesting, in document
  order, each element with its `parent` and, inside a dynamic panel's template, its `address`. `page` is the page's
  name, title or number (`"4"`); an unknown page is `NOT_FOUND` with the pages listed. The list stops at the context
  budget: `total` counts the page's elements and `next` is the position to read on from (`from: next`).
- `update_elements` takes either `changes` (each element with its properties) or `select` with `properties`: the
  same properties on every question of a page (`page`: name, title or number) or of a panel (`container`), on every
  level, template questions included; `types` selects elements of those types instead. Elements a property does not
  apply to are skipped and named in the result: `{ selected, applied, sample, skipped? }`, at most 20 addresses in
  `sample`. Each element is written as one in `changes` would be (§6), and the whole call is one undo step.
- A context offers its own tools to every model call and a skill's tools once the skill is loaded (§8.5, §9.3).
- `ask_user({ question, options, allowFreeText? })` and `reply({ kind, text })`, `kind` one of `explanation`, `info`,
  `refusal`, `failure`, end a request.
- `load_instructions({ name })` is the server's own (§9.3).

In `propose` mode a write tool's result carries `validation: { ok, stage, findings, attempt, attemptsLeft }`; while
`ok` is false and attempts remain, the model fixes the findings and calls the tool again.
`propose_filter({ value, title? })`: `value` is the whole filter, `title` its name (at most 32 characters).

## 6. Restrictions

Survey Creator sends what the application allows in `restrictions` of the user message: read-only, the allowed
operations, elements and properties. The model reads them as data; the client enforces them: a write they do not
allow gets `RESTRICTED`. A tool whose `operation` the newest restrictions do not allow is not offered (it saves the
prompt; the client's check stays).

## 7. Errors

Before the stream, JSON `{ code, message, retryAfterSec?, supported? }`:

| HTTP | code | When |
|---|---|---|
| 400 | `INVALID_REQUEST` | not JSON, too large, a field missing (`messages missing`, `protocol missing`, `client missing`, `ids missing`), a history of the wrong shape |
| 400 | `PROTOCOL_UNSUPPORTED` | no common protocol version (§8.2); `supported: { protocol: [...] }` |
| 400 | `CONTEXT_TYPE_UNSUPPORTED` | the server has no such context |
| 400 | `HISTORY_TAMPERED` | an assistant turn fails the signature check (§9.2) |
| 400 | `STEP_LIMIT` | the request took more steps than its context allows (§9.4) |
| 401 | `AUTH_FAILED` | the host's `auth` refused |
| 429 | `RATE_LIMITED` | the host's `rateLimit` refused; `retryAfterSec` |

In the stream, an `error` event: `LLM_INVALID_OUTPUT` (no valid tool call after the retry, §9.5), `LLM_UNAVAILABLE`
(the provider failed), `TIMEOUT`. `INTERNAL` is a client's own code for a step that ended without an assistant turn.

## 8. Versions and the prompts

### 8.1 Protocol versions

`MAJOR.MINOR`. A new tool or field is a new MINOR; a change that breaks a client is a new MAJOR. Prompts and tool
descriptions change in any version. A server keeps the current and the previous MAJOR.

### 8.2 Negotiation

The server speaks the newest version it supports with the client's MAJOR and a MINOR not above the client's. With
none, it answers `PROTOCOL_UNSUPPORTED` and the versions it supports. No client or library version is checked.

### 8.3 Tools by version

A prompt bundle's `tools` hold, by `MAJOR.MINOR`, the schemas a version added or changed. A client gets each tool in its
newest schema of a version not above the negotiated one, so it never sees a tool or a field newer than itself.

### 8.4 The order of the checks

Parsing and the caps, `auth`, `rateLimit`, the protocol (§8.2), the context type, the signatures and the step count
(§9.2), then the step.

### 8.5 The prompts

The prompts are data of the libraries: `surveyCorePrompts` (`survey-core/ai/prompts`: the `filter` context) and
`creatorPrompts` (`survey-creator-core/ai/prompts`: `expression`, `property`, `element`, `survey`). A bundle has a
`name`, the protocol versions it speaks, its `files` (`shared/`, `contexts/<type>/`, `skills/`), its `tools` by version
(§8.3), its `contexts` (`root`, `always`, `loadable`, `variants`, `tools`, `limits`, `localeLine`) and its `limits`.
A `loadable` entry is a file name, or a skill `{ file, tools }`: instructions with the tools they bring (§9.3). A
context's `tools` are offered to every model call; the `survey` and `element` contexts offer only the reads, `ask_user`,
`reply` and `load_instructions`, and their write tools come with the skills `add`, `change`, `move-remove`, `logic`
and `translate`.
The host passes its bundles to the server (`createAIHandler({ prompts })`); `mergeAIPrompts` checks them once, when the
server starts: a context type belongs to one bundle, a context names only the files and tools of its own bundle, and
the server speaks the protocol versions all its bundles share; the server also asks every context for the limits it
enforces (§9.4: `maxSteps` and the caps `requestBytes`, `messages`, `userText`, `toolResultBytes`, `toolCallsPerStep`).
A mistake throws. An application's own context is one more bundle. New prompts come with new versions of the libraries: the server updates its dependencies. The expression
syntax and a filter's functions are rendered from survey-core's parser-tested guide.

## 9. Server rules

### 9.1 Tool calls only

Every answer of the model is tool calls; free text is discarded. A provider that cannot force tool use (Claude Opus 5.5
refuses a forced `tool_choice`) asks for it in the system prompt; the drop policy (§9.5) catches the rest.

### 9.2 Signed turns

The server signs each assistant turn: `sig` is `<requestId>.<step>.<HMAC-SHA256>` over the canonical JSON of
`{ conversationId, requestId, step, toolCalls, loadedInstructions }` with the host's key. A turn whose signature does
not match is `HISTORY_TAMPERED`. The step count of a request comes from its signed turns, so a client cannot reset it.

### 9.3 load_instructions

The model loads an instruction file of its context by name; the server answers within the step (`status`
`loading_instructions`), at most `maxLoadsPerStep` times. The loaded names travel in `loadedInstructions` of the signed
turn and are in the system prompt of the later steps. A skill's tools are offered from the next model call of the same
step on, and in every later step: the server derives them from the signed `loadedInstructions`, so the client sends
nothing new. An answer that loads may carry other calls: its reads (tools of `kind` `read`, and of `kind` `navigate`
when the answer has no write: a navigation would show what the dropped write makes) are checked (§9.5) and are the
step's calls, with the loaded names, and the model is not asked again within the step; its writes, `ask_user` and
`reply` were written before the skill's text, so they are dropped (`DROPPED`, `with_load`) and the model sends them
again. A load of a file already loaded (at an earlier step, or earlier in this one) gets the short result
`{ ok: true, data: "already loaded (its text is in the system prompt)" }` (or `"... is above"`), not the text again: a
second copy reads as a new instruction, and the model repeats the writes it has made.

### 9.4 Limits

A bundle's `limits` and a context's own: `maxSteps`, `maxLoadsPerStep` and `caps` (the user text 2000 characters,
60 messages, a tool result 16384 bytes, a request 262144 bytes, calls per step, the lengths of replies and questions).
The caps are the request's context's: before the body is parsed the server takes the largest request any context
allows, then checks the request against its own context; a context type no bundle has gets the strictest caps. A client
keeps only a guard of 20 steps.

### 9.5 Dropped calls

A call is dropped when its tool is not offered, its arguments are not JSON or fail the schema, its `parseArg` is not a
SurveyJS expression, it is a second `ask_user` or `reply`, or the step has too many calls. A tool of the context that is
not offered is `not_loaded` (its skill is not loaded yet: the retry names the skill) or `not_allowed` (the restrictions,
§6). When every call of an answer is dropped, the server asks the model once more and says what was wrong (an answer with
no call at all: that it had none, and to call `reply` when the request is done); then it answers `LLM_INVALID_OUTPUT`.

### 9.6 Data in the prompt

The system prompt holds only the bundle's texts, the locale line and the application's instructions. Everything from
the client - the text, the context, the restrictions, tool results - goes into user and tool messages inside
`<survey_data>` … `</survey_data>`; a delimiter inside the data is escaped. Only the newest context is sent in full,
and only the tool results of the newest request: the results of earlier requests are replaced by a stub (a failure keeps
its error). A call with no result gets one: an `ask_user` that the next user message answers (`answerTo`) gets
`{ ok: true, data: { answer, optionId? } }`, the author's text and the chosen option; `reply` and an unanswered
`ask_user` get "shown to the author", any other call "not executed". A turn of the newest request that loaded skills
(`loadedInstructions`) is preceded by its `load_instructions` calls, each with the result "loaded (its text is in the
system prompt)": the model sees what it loaded. Their ids are `load-<message index>-<position>`, letters, digits and
`-` only, whatever the names (`pattern:masks` is not a valid id for every provider).

### 9.7 The application's instructions

`context.instructions`, at most 2000 characters, follows the bundle's texts under its own heading, never above the
safety rules. It is logged by its length only and is not repeated in the data the model reads.

### 9.8 Logs

The `log` hook gets codes, tool names and lengths - never user text, context or model output:

- `HISTORY_TAMPERED` when an assistant turn fails verification;
- `LLM_UNAVAILABLE` and `TIMEOUT` with the provider's HTTP status, when there is one;
- `DROPPED` with the tool and the reason of a dropped call (§9.5);
- `context_instructions` with the length of the application's instructions (§9.7).

`DROPPED` and `context_instructions` come from the step core of `survey-core/ai` through the same hook.

The other refusals of §7 are not logged: the host's `auth` and `rateLimit` hooks see their own answers.

## 10. Changes from the prototype protocol

- `client: { name, version? }` replaces `creatorVersion` and `bundleVersion`; `VERSION_MISMATCH` is gone.
- The prompts are the libraries' (§8.5): a client that sends its steps to a server carries no prompt text, and the
  server has no prompts of its own.
- Tool schemas by protocol version (`tools/<version>/`).
- The `filter` context and the `propose_filter` tool; `parseArg`; a context's `localeLine`.

## 11. Local assembly

A client may build the prompt itself instead of sending its steps to a server: `SurveyAIPlugin(survey, { prompts })`
and `CreatorAIPlugin(creator, { prompts })` with the same bundles (§8.5). The step is the same code - `prepareAIStep`
and `runAIStep` of `survey-core/ai`, run by `AILocalStepClient` - so the same request gives the same prompt as on a
server. Instead of a provider, the plugin raises `onPrompt { prompt, contextType, request, signal, callback }`:
`prompt` is `{ system, messages, tools }`; the application sends it to its model however it wants and passes
`callback({ toolCalls, usage? })` or `callback({ error })`. The calls are checked as on a server (§9.5). The events are
those of §2.1; the assistant turns are not signed (`sig` is empty) - the history never leaves the browser - and the
client counts the steps against the context's `maxSteps`. `PROTOCOL_UNSUPPORTED`, `CONTEXT_TYPE_UNSUPPORTED`,
`STEP_LIMIT`, `LLM_INVALID_OUTPUT` and `LLM_UNAVAILABLE` (with the application's error text) come as `error` events.

The endpoint an `onPrompt` handler sends the prompt to gets `system` and `tools` from the browser: by its nature it is
a proxy to the application's model, and its guards are the application's - the user's authorization, a model fixed on
the server (never taken from the request), a `max_tokens` cap, a limit on the body size, a rate limit and a log. What
it translates is the model call of §12.

## 12. The model call (adapters)

The third part of a step - the prompt to the model and its answer back - is the application's: SurveyJS depends on no
model and no model API, and the code that talks to one can be written in any language. The contract is the same for
the `provider` of `createAIHandler` (a server) and the `onPrompt` event (§11):

- In: `{ system, messages, tools }`. `system` is a string; a tool is `{ name, description, parameters }`, with
  `parameters` a JSON Schema (the subset of §5). A message (`AIProviderMessage` of `survey-core/ai`) is one of:
  - `{ role: "user", content }` - the user's text with the data (§9.6), or the note of a retry (§9.5);
  - `{ role: "assistant", toolCalls: [{ id, name, args }] }` - the model's calls, of earlier steps or of this one
    (`load_instructions`, §9.3); `args` is an object;
  - `{ role: "tool", toolCallId, content }` - the result of a call, a string (JSON, or the text of an instruction file).
- Out: `{ toolCalls, usage? }` - `toolCalls: [{ id, name, args }]`, `usage: { inputTokens, outputTokens }`. `onPrompt`
  passes the same object to `callback`; a failure is `callback({ error })` there and a thrown error in a provider.

```json
{ "system": "...",
  "tools": [{ "name": "get_outline", "description": "...", "parameters": { "type": "object", "properties": {} } }],
  "messages": [
    { "role": "user", "content": "<survey_data>...</survey_data>\nshow comments only if pets is Dog" },
    { "role": "assistant", "toolCalls": [{ "id": "c1", "name": "get_outline", "args": {} }] },
    { "role": "tool", "toolCallId": "c1", "content": "{\"ok\":true,\"data\":...}" }] }
```

What an adapter translates, and what it may leave to the step core:

- Roles. `system` goes where the model API takes a system prompt; an assistant message's calls become the API's tool
  calls, and a tool message the API's tool result, matched by `toolCallId`. Every call in the history has exactly one
  result, in the order of the calls (`ask_user` and `reply` get a placeholder).
- Turns. A tool message can be followed by a user message (the note of a retry, a request after `ask_user`). An API
  that wants strictly alternating turns (Anthropic, Gemini) gets the tool results and the text merged into one turn.
- Arguments. `args` is an object here. An API that keeps arguments as a JSON string (OpenAI) gets `JSON.stringify(args)`
  in the history; an answer may also give them as a JSON string - the core parses it (blank: no arguments; not JSON:
  the call is dropped as `bad_json`).
- Ids. A model API without call ids may leave `id` out: the core gives every call one, and its result in the history
  carries it.
- Schemas. The tools have optional properties: do not switch on a strict schema mode (OpenAI `strict: true`), which
  wants every property required. The Responses API turns it on by default, so send `strict: false` there.
- Text. An answer with text and no tool call is `toolCalls: []`, not an error: the core asks once more (§9.5).
- Refusals and cut-off answers. A refusal the API reports (Anthropic `stop_reason: "refusal"`, OpenAI `refusal`) and
  an answer cut off by a limit (Anthropic `max_tokens`, Chat Completions `finish_reason: "length"`, Responses
  `status: "incomplete"`) are failures: `callback({ error })` or a thrown error, not `toolCalls: []`. Asking once more
  would meet the same classifier or the same limit, and a cut-off set of calls could apply half a change. Such an
  answer was paid for: a ready-made adapter keeps its usage on the error (`{ error, usage }`), and a provider puts it
  on its thrown error, so that `onUsage` meters the step.
- Failures. A thrown error or `callback({ error })` means the model or the transport failed: the client gets
  `LLM_UNAVAILABLE` with its text, so keep secrets out of it.
- Cancelling. Pass `signal` on (to `fetch` or the model SDK): a step over `stepTimeoutMs` and a client that goes away
  abort through it.
- Reasoning. The history carries the calls only: reasoning a model returns besides them (thinking blocks, reasoning
  items) is not kept between steps.

The mapping, for an adapter in another language:

| This contract | OpenAI Chat Completions | OpenAI Responses | Anthropic Messages |
|---|---|---|---|
| `system` | a first message `role: "system"` | `instructions` | `system` |
| user message | `role: "user"` | `{ role: "user", content }` | `role: "user"` |
| assistant `toolCalls` | `tool_calls: [{ id, type: "function", function: { name, arguments } }]` | `function_call` items `{ call_id, name, arguments }` | `tool_use` blocks `{ id, name, input }` |
| tool message | `role: "tool", tool_call_id` | `function_call_output { call_id, output }` | `tool_result { tool_use_id, content }` in a user turn |
| a tool | `{ type: "function", function: { name, description, parameters } }` | `{ type: "function", name, description, parameters }` | `{ name, description, input_schema }` |

**Ready-made adapters (beta).** `survey-core/ai/adapters` translates this contract for Anthropic Messages, OpenAI
Chat Completions and the OpenAI Responses API, in a browser and in Node: `toAnthropicRequest` / `fromAnthropicResponse`,
`toOpenAIChatRequest` / `fromOpenAIChatResponse`, `toOpenAIResponsesRequest` / `fromOpenAIResponsesResponse`. They are
pure functions - no network, keys or SDK. A `to*Request` gives only the prompt's part of the API request: the system
prompt, the messages, the tools and `tool_choice`. The model, the token limit, the key and every other setting are the
application's, added on its server. A `from*Response` gives the answer for `callback` - `{ toolCalls, usage? }`, or
`{ error }` for a refusal, a cut-off answer or the API's error body; a provider throws that error. Rule §9.1 in each
API's terms: OpenAI gets `tool_choice: "required"`; Claude gets `tool_choice: { type: "auto" }` (newer models reject a
forced choice) and a line at the end of the system prompt that asks for tool calls only. The entry is beta: until it
has run against each API with a real key, the exact shape of a request is not promised and follows the current API.

```ts
import { toAnthropicRequest, fromAnthropicResponse } from "survey-core/ai/adapters";

ai.onPrompt.add((_, o) => {
  fetch("/api/llm-raw", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(toAnthropicRequest(o.prompt)), signal: o.signal })
    .then(r => r.json().catch(() => ({})).then(raw => {
      const answer = fromAnthropicResponse(raw);
      // a status the adapter cannot read (the endpoint's own 401 or 502) must not pass for a text answer
      o.callback(!r.ok && !("error" in answer) ? { error: "The model endpoint answered " + r.status } : answer);
    }))
    .catch(e => { if (e.name !== "AbortError") o.callback({ error: e.message }); });
});
```

With the adapters in the browser, the endpoint behind `onPrompt` has no translation to do, whatever its language. It
takes only the fields a `to*Request` gives (Anthropic: `system`, `messages`, `tools`, `tool_choice`; Chat Completions:
`messages`, `tools`, `tool_choice`; Responses: `instructions`, `input`, `tools`, `tool_choice`), and in `tools` it accepts
only function tools: Anthropic, a tool without `type` (or `type: "custom"`); OpenAI, `type: "function"`. Any other
tool is one of the API's server tools (web search, code execution), paid apart. The endpoint adds the model, the token
limit and the key, and passes the API's answer back as is, whatever its status. An endpoint that forwards the whole
body, or every tool, lets a browser choose the model, the token limit and the API's paid server tools (§11).

The adapters of `survey-ai-server/providers` are worked examples built on these functions, not part of the contract. A
server whose model call runs in another service or language uses a provider that posts this prompt there (the package's
README, "HTTP provider").
