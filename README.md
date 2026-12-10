# survey-ai-server

The AI server of SurveyJS. It builds the prompts of the AI features of SurveyJS Form Library (the AI filter of a
Filter Control) and Survey Creator (the AI plugin, `survey-creator-core/ai`) and runs one step of the SurveyJS AI
protocol ([PROTOCOL.md](./PROTOCOL.md)) against a model provider. A browser sends only the user's text and a context;
the prompts stay on the server.

## Mount the handler

`createAIHandler(options)` returns `(req: Request) => Promise<Response>` for any Fetch-API host. Serve it at
`<serviceUrl>/step`.

Next.js (`app/api/ai/step/route.ts`):

```ts
import { createAIHandler } from "survey-ai-server";
import { createAnthropicProvider } from "survey-ai-server/providers/anthropic";

export const runtime = "nodejs";
const handler = createAIHandler({ provider: createAnthropicProvider(), signingKey: process.env.SURVEYJS_AI_SIGNING_KEY! });
export function POST(req: Request) { return handler(req); }
```

In `next.config.ts`, add `serverExternalPackages: ["survey-ai-server"]`: the handler finds its instruction bundle
next to its own code, and a bundled copy would not.

The clients:

```ts
import { settings } from "survey-core";
// a Filter Control's AI filter, and Survey Creator's AI plugin unless its serviceUrl option says otherwise
settings.ai.serviceUrl = "/api/ai";
```

## Options

| Option | |
|---|---|
| `provider` | the model (below) |
| `signingKey` | required: the HMAC key that signs the assistant turns; any long random string, the same on every instance |
| `bundlePath` | an own instruction bundle; by default the package's `dist/bundle` |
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
  provider, signingKey,
  // yourAuthorCheck and yourLimiter are the application's own
  auth: async (req, body) => body.contextType === "filter"
    ? { ok: true, userId: "anonymous:" + (req.headers.get("x-forwarded-for") || "") }
    : yourAuthorCheck(req),
  rateLimit: async ({ userId, body }) => yourLimiter(body.contextType === "filter" ? 20 : 200).take(userId)
    ? { ok: true } : { ok: false, retryAfterSec: 60 },
});
```

Headers: Survey Creator's plugin adds them in `ai.onRequestSending`; a Filter Control's requests go through
`survey.onAIRequestSending`.

## Providers

- `createAnthropicProvider(model = "claude-opus-5-5")` (`survey-ai-server/providers/anthropic`, needs
  `@anthropic-ai/sdk`). Credentials: `ant auth login` on your machine, or `ANTHROPIC_API_KEY` on a server.
- `createOpenAIProvider(apiKey, model, reasoningEffort?)` (`survey-ai-server/providers/openai`).
- `createMockProvider()` (`survey-ai-server/providers/mock`): a deterministic stand-in that understands a few phrases
  per context; the whole protocol runs for real.

Another provider is a function `({ system, messages, tools, signal }) => Promise<{ toolCalls, usage }>`.

## The instruction bundle

`prompts/` holds the instructions of every context and the tool schemas by protocol version; `npm run build` makes
`dist/bundle` with `manifest.json` and the hash of every file. The prompts are part of this MIT package. An own set
goes through `bundlePath`.

## Develop

```sh
npm install --no-package-lock   # survey-core and survey-creator-core come from the sibling SurveyJS checkouts
npm test                        # rebuilds dist/bundle first
npm run typecheck
npm run build
```
