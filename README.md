# survey-ai-server

The AI server of SurveyJS. It runs one step of the SurveyJS AI protocol ([PROTOCOL.md](./PROTOCOL.md)) for the AI
features of SurveyJS Form Library (the AI filter of a Filter Control, `survey-core/ai`) and Survey Creator (the AI
plugin, `survey-creator-core/ai`) against a model provider. The prompts come from the libraries
(`survey-core/ai-prompts`, `survey-creator-core/ai-prompts`): a browser sends only the user's text and a context, and
the server builds the prompt.

## Mount the handler

`createAIHandler(options)` returns `(req: Request) => Promise<Response>` for any Fetch-API host. Serve it at
`<serviceUrl>/step`.

Next.js (`app/api/ai/step/route.ts`):

```ts
import { createAIHandler } from "survey-ai-server";
import { createAnthropicProvider } from "survey-ai-server/providers/anthropic";
import { surveyCorePrompts } from "survey-core/ai-prompts";
import { creatorPrompts } from "survey-creator-core/ai-prompts"; // not needed for Filter Controls alone

export const runtime = "nodejs";
const handler = createAIHandler({
  prompts: [surveyCorePrompts, creatorPrompts],
  provider: createAnthropicProvider(),
  signingKey: process.env.SURVEYJS_AI_SIGNING_KEY!,
});
export function POST(req: Request) { return handler(req); }
```

The clients:

```ts
import { SurveyAIPlugin } from "survey-core/ai";
import { CreatorAIPlugin } from "survey-creator-core/ai";
// the Filter Controls of a form
new SurveyAIPlugin(survey, { serviceUrl: "/api/ai" });
// Survey Creator's AI assistant; the Filter Controls of its Preview get the same AI server
new CreatorAIPlugin(creator, { serviceUrl: "/api/ai" });
```

## Options

| Option | |
|---|---|
| `prompts` | required: the prompt bundles of the contexts to serve - `[surveyCorePrompts, creatorPrompts]`, or `surveyCorePrompts` alone for Filter Controls; checked when the handler is created (PROTOCOL.md §8.5) |
| `provider` | the model (below) |
| `signingKey` | required: the HMAC key that signs the assistant turns; any long random string, the same on every instance |
| `auth(req, body)` | `{ ok, userId? }`; `ok: false` answers 401 |
| `rateLimit({ userId, body })` | `{ ok: true }` or `{ ok: false, retryAfterSec }` (429) |
| `onUsage({ userId, requestId, step, contextType, client, usage })` | tokens of each step |
| `stepTimeoutMs` | 60000 by default |
| `log(event)` | codes, tool names and lengths only |

## Respondents and authors

A Filter Control's AI filter works in the published form: its requests come from respondents, often anonymous, with
`body.contextType === "filter"`. Survey Creator's come from authors. `auth` and `rateLimit` get the body, so a host can
treat the two apart:

```ts
createAIHandler({
  prompts, provider, signingKey,
  // yourAuthorCheck and yourLimiter are the application's own
  auth: async (req, body) => body.contextType === "filter"
    ? { ok: true, userId: "anonymous:" + (req.headers.get("x-forwarded-for") || "") }
    : yourAuthorCheck(req),
  rateLimit: async ({ userId, body }) => yourLimiter(body.contextType === "filter" ? 20 : 200).take(userId)
    ? { ok: true } : { ok: false, retryAfterSec: 60 },
});
```

Headers: a form adds them in `SurveyAIPlugin.onRequestSending`; Survey Creator in `ai.onRequestSending` of its
`CreatorAIPlugin`, which also gets the requests of the Filter Controls in its Preview.

## Model adapters: examples

The contract is the `AIProvider` type alone: `({ system, messages, tools, signal }) => Promise<{ toolCalls, usage? }>`.
PROTOCOL.md §12 describes the messages, what an adapter translates and what it may leave to the step core (missing
call ids, arguments as a JSON string).

The two model adapters below translate with `survey-core/ai-adapters` (`toAnthropicRequest` / `fromAnthropicResponse`,
and the same pairs for OpenAI Chat Completions and Responses; PROTOCOL.md §12, "Ready-made adapters") and add only what
is the server's: the model, the token limit, the key. The entry is beta: until it has run against each API with a real
key, the exact shape of a request is not promised. The same functions run in a browser: in the local assembly an
`onPrompt` handler can translate the prompt itself and post it to an endpoint that takes only the fields an adapter
gives, accepts only function tools (no paid server tools) and adds the key - an endpoint with no translation code, in
any language.

The adapters below are examples to copy and change, not part of the contract:

- `createAnthropicProvider(model = "claude-opus-5-5")` (`survey-ai-server/providers/anthropic`, needs
  `@anthropic-ai/sdk`). Credentials: `ant auth login` on your machine, or `ANTHROPIC_API_KEY` on a server.
- `createOpenAIProvider(apiKey, model, reasoningEffort?)` (`survey-ai-server/providers/openai`).
- `createMockProvider()` (`survey-ai-server/providers/mock`): a test double, not a model - a deterministic stand-in
  that understands a few phrases per context, so the whole protocol runs for real in demos and tests.

### HTTP provider: the model call in another service

When the model call lives elsewhere - a .NET or PHP backend, another service - this server forwards the neutral
prompt there and gets the calls back:

```ts
import type { AIProvider } from "survey-ai-server";

// MODEL_URL: the application's own endpoint; MODEL_KEY: a server-to-server key that never reaches a browser
const httpProvider: AIProvider = async ({ system, messages, tools, signal }) => {
  const res = await fetch(process.env.MODEL_URL!, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.MODEL_KEY },
    body: JSON.stringify({ system, messages, tools }),
    signal,
  });
  if (!res.ok) throw new Error("The model endpoint answered " + res.status);
  const answer = await res.json();
  if (!answer || !Array.isArray(answer.toolCalls)) throw new Error("The model endpoint gave no toolCalls");
  return answer;
};
```

The endpoint checks the key, calls its model - a model and a `max_tokens` fixed there - translates the API as
PROTOCOL.md §12 shows, and answers `{ "toolCalls": [{ "id", "name", "args" }], "usage"?: { "inputTokens", "outputTokens" } }`:

```sh
curl -s "$MODEL_URL" -H "Authorization: Bearer $MODEL_KEY" -H "Content-Type: application/json" \
  -d '{"system":"...","messages":[{"role":"user","content":"..."}],"tools":[...]}'
# {"toolCalls":[{"id":"c1","name":"propose_filter","args":{"value":"{age} > 18","title":"Adults"}}]}
```

## The prompts

The prompts and tool schemas are data of `survey-core/ai-prompts` and `survey-creator-core/ai-prompts`; this package
has none of its own. New prompts come with new versions of those packages: update them. An application's own context
is one more bundle in `prompts` (PROTOCOL.md §8.5). A browser can build the same prompts itself and send them to a
model of its own, with no AI server (PROTOCOL.md §11). The endpoint it sends them to is a proxy to your model: its
authorization, the model, `max_tokens`, the body size and the rate limit are yours to set (PROTOCOL.md §11).

## Develop

```sh
npm install --no-package-lock   # survey-core and survey-creator-core come from the sibling SurveyJS checkouts
npm test
npm run typecheck
npm run build
```
