# survey-ai-server

The AI server of SurveyJS. It runs one step of the SurveyJS AI protocol ([PROTOCOL.md](./PROTOCOL.md)) for the AI
features of SurveyJS Form Library (the AI filter of a Filter Control, `survey-core/ai`) and Survey Creator (the AI
plugin, `survey-creator-core/ai`) against a model provider. The prompts come from the libraries
(`survey-core/ai/prompts`, `survey-creator-core/ai/prompts`): a browser sends only the user's text and a context, and
the server builds the prompt.

## Mount the handler

`createAIHandler(options)` returns `(req: Request) => Promise<Response>` for any Fetch-API host. Serve it at
`<serviceUrl>/step`.

Next.js (`app/api/ai/step/route.ts`):

```ts
import { createAIHandler } from "survey-ai-server";
import { createAnthropicProvider } from "survey-ai-server/providers/anthropic";
import { surveyCorePrompts } from "survey-core/ai/prompts";
import { creatorPrompts } from "survey-creator-core/ai/prompts"; // not needed for Filter Controls alone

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

## Run in a container

The image runs the handler as a service configured by its environment: `POST /step` for the application's backend and
`GET /healthz` for the container runtime. Browsers do not reach it. The backend authorizes the user, limits the rate and
forwards each step with a service token; the container publishes no port.

```sh
cp example.env .env           # the two secrets; SURVEYJS_AI_PROVIDER=mock runs without a model
npm run pack:vendor           # survey-core and survey-creator-core with their ai entries, from their builds
docker compose up --build -d  # compose.yaml: the service survey-ai on the compose network
```

Until the ai entries of survey-core and survey-creator-core are on npm, the image installs the tarballs that
`npm run pack:vendor` makes of their builds: the `file:` paths of `devDependencies`, or
`npm run pack:vendor -- --core <dir> --creator <dir>`. Then a version or range on npm replaces them:
`SURVEY_CORE=3.4.0` and `SURVEY_CREATOR_CORE=3.4.0` in `.env`, or `--build-arg`.

| Variable | |
|---|---|
| `SURVEYJS_AI_SIGNING_KEY` | required, at least 32 characters: signs the assistant turns; the same on every replica |
| `SURVEYJS_AI_SERVICE_TOKEN` | required, at least 32 characters: the backend sends `Authorization: Bearer <token>` |
| `SURVEYJS_AI_PROVIDER` | required: `anthropic`, `openai` or `mock` (a test double) |
| `SURVEYJS_AI_MODEL` | `claude-opus-5-5` for `anthropic`; required for `openai` |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | the key of the provider in use: required |
| `SURVEYJS_AI_OPENAI_REASONING_EFFORT` | `openai`: the Responses API with this effort |
| `SURVEYJS_AI_PROMPTS` | `survey-core,survey-creator-core` by default; `survey-core` alone serves Filter Controls only |
| `SURVEYJS_AI_STEP_TIMEOUT_MS` | 60000 |
| `PORT` | 8080 |

A secret `X` may come from a file instead: `X_FILE=/run/secrets/x`. compose.yaml passes both; for Docker secrets,
uncomment its two `secrets` blocks and point them at the files. A start with a missing or invalid variable fails and lists
every problem; compose.yaml also requires `SURVEYJS_AI_PROVIDER`, so a forgotten one is never a silent mock.

The backend: a Next.js route at `app/api/ai/step/route.ts`, so the clients keep `serviceUrl: "/api/ai"`:

```ts
// SURVEYJS_AI_URL: http://survey-ai:8080/step; yourSession and yourLimiter are the application's own
export async function POST(req: Request) {
  const user = await yourSession(req);
  if (!user) return Response.json({ code: "AUTH_FAILED", message: "Not authorized." }, { status: 401 });
  if (!(await yourLimiter.take(user.id))) return Response.json({ code: "RATE_LIMITED", message: "Rate limited.", retryAfterSec: 60 }, { status: 429 });
  const upstream = await fetch(process.env.SURVEYJS_AI_URL!, {
    method: "POST",
    // the headers are the backend's own: a browser cannot set X-SurveyJS-AI-User
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.SURVEYJS_AI_SERVICE_TOKEN, "X-SurveyJS-AI-User": user.id },
    body: await req.text(),
    signal: req.signal,
  });
  return new Response(upstream.body, { status: upstream.status, headers: {
    "Content-Type": upstream.headers.get("Content-Type") || "application/json", "Cache-Control": "no-cache, no-transform" } });
}
```

The backend can read `body.contextType` to treat respondents and authors apart, as above.

- The server keeps nothing between steps: any replica serves any step, with no sticky sessions.
- Logs are JSON lines on stdout: `listening` at the start, one `request` line per request, one `usage` line per step
  with the user's id, and the codes of PROTOCOL.md §9.8 - never the user's text. The backend also sees the usage in the
  `done` event.
- A stop (SIGTERM) refuses new connections and lets the running steps finish, at most the step timeout and 5 seconds;
  `stop_grace_period` in compose.yaml is longer.
- The image holds survey-creator-core, whose license is its own, not MIT: check its terms before you distribute the
  image.

## Model adapters: examples

The contract is the `AIProvider` type alone: `({ system, messages, tools, signal }) => Promise<{ toolCalls, usage? }>`.
PROTOCOL.md §12 describes the messages, what an adapter translates and what it may leave to the step core (missing
call ids, arguments as a JSON string).

The two model adapters below translate with `survey-core/ai/adapters` (`toAnthropicRequest` / `fromAnthropicResponse`,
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

The prompts and tool schemas are data of `survey-core/ai/prompts` and `survey-creator-core/ai/prompts`; this package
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
