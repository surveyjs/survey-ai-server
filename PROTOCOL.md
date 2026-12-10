# The SurveyJS AI protocol 1.0

The protocol between a SurveyJS client - a Filter Control of SurveyJS Form Library (`survey-core`) or the AI plugin of
Survey Creator (`survey-creator-core/ai`) - and an AI server such as `survey-ai-server`. The server builds every
prompt; a client sends only the user's text, its context, what the application allows and the conversation so far.
The wire types are survey-core's (`src/ai/protocol/types.ts`).

## 1. Roles

- **Client**: collects the context (the survey, a property, the fields of a filter), runs the tools the model calls
  (reads, proposals, changes), checks every proposed value and shows the result. It keeps the conversation.
- **Server**: stateless. For one step it builds the system prompt from its instruction bundle (§8.5), sends the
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
| `element` | Survey Creator | one element and its properties | `add_elements`, `update_elements`, `remove_elements`, `move_element` |
| `survey` | Survey Creator | the outline of the survey | as `element` |
| `filter` | Filter Control; Survey Creator for a preset's expression | `kind: "filter"`, `currentValue`, `fields` (`name`, `title`, `valueType`, `editor`, `operators`, `choices`), `list` (a bound control's records), `locales.survey`, `truncated` | `propose_filter` |

`context.instructions`: the application's instructions for this context (§9.7).

## 5. Tools

A tool schema (`tools/<version>/<name>.json`): `name`, `description`, `side` (`client` or `server`), `kind`, `modes`,
`contextTypes`, `inputSchema` (a JSON Schema subset: `type`, `enum`, `properties`, `required`,
`additionalProperties: false`, `items`, `maxItems`, `maxLength`, `minimum`, `maximum`), `caps`, and `parseArg` for a
tool whose argument is an expression (§9.5).

- Client tools run in the client. Reads (`get_outline`, `get_element`, `search_elements`, `list_questions`,
  `get_property_schema`, `get_expression_context`) return data; `select_element` moves the selection; write tools
  propose or change (§4).
- `ask_user({ question, options, allowFreeText? })` and `reply({ kind, text })`, `kind` one of `explanation`, `info`,
  `refusal`, `failure`, end a request.
- `load_instructions({ name })` is the server's own (§9.3).

In `propose` mode a write tool's result carries `validation: { ok, stage, findings, attempt, attemptsLeft }`; while
`ok` is false and attempts remain, the model fixes the findings and calls the tool again.
`propose_filter({ value, title? })`: `value` is the whole filter, `title` its name (at most 32 characters).

## 6. Restrictions

Survey Creator sends what the application allows in `restrictions` of the user message: read-only, the allowed
operations, elements and properties. The model reads them as data; the client enforces them: a write they do not
allow gets `RESTRICTED`.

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
| 503 | `BUNDLE_UNAVAILABLE` | the instruction bundle is missing or a file fails its hash (§8.5) |

In the stream, an `error` event: `LLM_INVALID_OUTPUT` (no valid tool call after the retry, §9.5), `LLM_UNAVAILABLE`
(the provider failed), `TIMEOUT`. `INTERNAL` is a client's own code for a step that ended without an assistant turn.

## 8. Versions and the instruction bundle

### 8.1 Protocol versions

`MAJOR.MINOR`. A new tool or field is a new MINOR; a change that breaks a client is a new MAJOR. Prompts and tool
descriptions change in any version. A server keeps the current and the previous MAJOR.

### 8.2 Negotiation

The server speaks the newest version it supports with the client's MAJOR and a MINOR not above the client's. With
none, it answers `PROTOCOL_UNSUPPORTED` and the versions it supports. No client or bundle version is checked.

### 8.3 Tools by version

`tools/<MAJOR.MINOR>/` holds the schemas a version added or changed. A client gets each tool in its newest schema of a
version not above the negotiated one, so it never sees a tool or a field newer than itself.

### 8.4 The order of the checks

Parsing and the caps, `auth`, `rateLimit`, the protocol (§8.2), the context type, the signatures and the step count
(§9.2), then the step.

### 8.5 The bundle

`manifest.json` and the files: `shared/`, `contexts/<type>/`, `skills/`, `tools/<version>/`. The manifest lists the
protocol versions, the contexts (`root`, `always`, `loadable`, `variants`, `tools`, `limits`, `localeLine`), the
limits and the SHA-256 of every file; a file that does not match makes the bundle unavailable (§7). The expression
syntax and a filter's functions are generated from survey-core when the bundle is built.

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
turn and are in the system prompt of the later steps.

### 9.4 Limits

The manifest's `limits` and a context's own: `maxSteps`, `maxLoadsPerStep` and `caps` (the user text 2000 characters,
60 messages, a tool result 16384 bytes, a request 262144 bytes, calls per step, the lengths of replies and questions).
A client keeps only a guard of 20 steps.

### 9.5 Dropped calls

A call is dropped when its tool is not offered, its arguments are not JSON or fail the schema, its `parseArg` is not a
SurveyJS expression, it is a second `ask_user` or `reply`, or the step has too many calls. When every call of an answer
is dropped, the server asks the model once more and says what was wrong; then it answers `LLM_INVALID_OUTPUT`.

### 9.6 Data in the prompt

The system prompt holds only the bundle's texts, the locale line and the application's instructions. Everything from
the client - the text, the context, the restrictions, tool results - goes into user and tool messages inside
`<survey_data>` … `</survey_data>`; a delimiter inside the data is escaped. Only the newest context is sent in full.

### 9.7 The application's instructions

`context.instructions`, at most 2000 characters, follows the bundle's texts under its own heading, never above the
safety rules. It is logged by its length only and is not repeated in the data the model reads.

### 9.8 Logs

The `log` hook gets codes, tool names and lengths - never user text, context or model output:

- `BUNDLE_UNAVAILABLE` when the instruction bundle cannot be loaded;
- `HISTORY_TAMPERED` when an assistant turn fails verification;
- `LLM_UNAVAILABLE` and `TIMEOUT` with the provider's HTTP status, when there is one;
- `DROPPED` with the tool and the reason of a dropped call (§9.5);
- `context_instructions` with the length of the application's instructions (§9.7).

The other refusals of §7 are not logged: the host's `auth` and `rateLimit` hooks see their own answers.

## 10. Changes from the prototype protocol

- `client: { name, version? }` replaces `creatorVersion` and `bundleVersion`; `VERSION_MISMATCH` is gone.
- The bundle is the server's: clients carry no prompt text and no tool schemas.
- Tool schemas by protocol version (`tools/<version>/`).
- The `filter` context and the `propose_filter` tool; `parseArg`; a context's `localeLine`.
