# Which LLM layer lets Almirah support cloud and local models with tool calling?

Research for issue #7. Sources checked on **2026-11-26**. Prices are USD list prices on that date and change often; re-check before relying on them.

**Answer**

- Use the **Vercel AI SDK (`ai` v7)** as the one LLM layer. Define each typed query tool once (Zod `inputSchema` + `execute`) and run the multi-step loop with `generateText`/`streamText` + `stopWhen`. Swap providers through `createProviderRegistry` (`anthropic:…`, `openai:…`, `ollama:…`).
- Cloud: `@ai-sdk/anthropic` (main) and `@ai-sdk/openai`. Local: `ai-sdk-ollama`, or `@ai-sdk/openai-compatible` pointed at Ollama's `/v1`. Cloudflare's own Agents SDK is built on AI SDK v6/v7, so the same code runs on Workers and Node. But a Worker cannot reach an Ollama on your home LAN, so local models mean running on Node at home.
- Cost of a typical 3-step family question (~15k input / ~1.5k output tokens): about **$0.09 on Claude Opus 5.5**, **$0.045 on Sonnet 5.5**, **$0.002 on Haiku 5.5**. Prompt caching cuts that by roughly 30-45%.
- Local models that fit consumer hardware (≤32B) can call tools over several steps, but clearly less reliably. On BFCL V4's multi-turn category, Qwen3-32B scores 47.9% and Qwen3-8B 41.8%, against 68.4% for Claude Opus 4.5. Treat local mode as a degraded privacy/offline option and measure it on Almirah's own eval.

---

## 1. Options compared

| Option | Tool-calling across providers | Workers + Node | Verdict |
|---|---|---|---|
| **Vercel AI SDK v7** (`ai` + provider packages) | One tool definition (Zod or JSON Schema) and one multi-step loop for Anthropic, OpenAI, Ollama and any OpenAI-compatible server. [tools docs][aisdk-tools], [providers][aisdk-providers] | Yes. Cloudflare Agents SDK peers on `ai@^6 \|\| ^7` [cf-v7] | **Pick this** |
| Direct provider SDKs (`@anthropic-ai/sdk`, `openai`, `ollama`) | Full feature access, but you write and maintain one adapter per provider: different tool schemas, message shapes and thinking-block rules | Yes | More code for no gain at Almirah's scale. Use the AI SDK's `providerOptions` when you need Claude-only features |
| One OpenAI-compatible endpoint for everything | Ollama `/v1` supports `tools` but **not `tool_choice`** [ollama-openai]. Anthropic's OpenAI layer is "not considered a long-term or production-ready solution", **ignores `strict`**, has **no prompt caching**, and returns no thinking [claude-openai] | Yes | Loses caching and schema guarantees on the main (Claude) provider. Avoid |

## 2. How the AI SDK covers the requirements

- **Typed tools.** Each tool is `description` + `inputSchema` ("A Zod schema or a JSON schema") + async `execute`. The `tool` helper gives you type inference. [aisdk-tools]
- **Multi-step loop.** "With the `stopWhen` setting, you can enable multi-step calls in `generateText` and `streamText`." Built-in stop conditions are `isStepCount(n)`, `hasToolCall(...)` and `isLoopFinished()`. [aisdk-tools]
- **Pluggable providers.** `createProviderRegistry({ anthropic, openai, ... })` with `registry.languageModel('anthropic:claude-sonnet-5-5')` lets a config string pick the model. `customProvider` adds aliases. [aisdk-registry]
- **Versions checked:** `ai` 7.0.183 (peer `zod ^3.25.76 || ^4.1.8`) [npm-ai]; `@ai-sdk/anthropic` 4.0.110 [npm-anthropic]; `ai-sdk-ollama` 4.6.3 (peer `ai ^7.0.137`, built on the official `ollama` JS client) [npm-ollama]. The `engines` field says Node ≥ 22 for Node installs.
- **Providers.** Tool usage and tool streaming are supported on all Anthropic, OpenAI and Google models in the official provider table [aisdk-providers]. Ollama is covered by community providers: `ai-sdk-ollama` is the one recommended "when you need reliable tool calling", and `ollama-ai-provider-v2` is the other [aisdk-ollama]. `@ai-sdk/openai-compatible` supports "Tool calling with streaming support" against any `baseURL` [aisdk-compat].
- **Cloudflare Workers.** Cloudflare's `agents`, `@cloudflare/ai-chat` and `@cloudflare/think` packages "now support AI SDK v6 and v7", and "Applications can also adopt v7 without changing the Cloudflare Agents APIs they use" [cf-v7]. Cloudflare's `createAI` returns a full ProviderV4 that works with `generateText`, `streamText` and tools. The older `workers-ai-provider` is deprecated [cf-aisdk].

### Deployment fact for later decisions

A local model is reachable only from wherever the Almirah server runs. On Workers, `localhost:11434` is not your home machine. So "local AI" implies a Node deployment at home, or a tunnel from the Worker to the home machine (which defeats much of the point). Decide this together with the hosting ticket.

## 3. Claude specifics the code must respect

These come from the AI SDK Anthropic provider docs [aisdk-anthropic] and the Claude docs [claude-models], [claude-openai].

- **Current model IDs:** `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`. **Claude Haiku 5.5 has been released** (1M context) and is far cheaper than `claude-haiku-4-5-20251001`. All three use adaptive thinking. Default effort is `medium` on Opus 5.5 and Haiku 5.5 and `high` on Sonnet 5.5. [claude-models]
- **No forced tool choice.** Opus 5.5 and Sonnet 5.5 (and Fable 5.1/5.2) return a 400 error for forced tool use, so do not set the AI SDK's `toolChoice: 'required'` or a named tool. Keep `'auto'` and steer from the prompt. The AI SDK notes that its `jsonTool` structured-output mode cannot be used with these models. [claude-openai], [aisdk-anthropic]
- **Thinking blocks are bound to the request content.** "If that content changes between requests, the thinking blocks after the change become invalid." So keep each conversation append-only, and do not rewrite earlier messages, the system prompt or the tool set mid-loop (for example in `prepareStep`). [aisdk-anthropic]
- **Prompt caching** works through `providerOptions.anthropic.cacheControl`. Prompts shorter than the minimum (1024-4096 tokens depending on model) are not cached. [aisdk-anthropic] Keep the system prompt and tool list byte-stable so the prefix caches.
- **Tool overhead:** with `tool_choice: auto`, the tools system prompt adds 286 tokens per request on Opus 5.5, Sonnet 5.5 and Haiku 5.5, plus the tokens of your tool definitions. [claude-pricing]
- The 4.7+ tokenizer "produces approximately 30% more tokens for the same text" than older models. Token estimates below use the current tokenizer. [claude-pricing]

## 4. Per-question cost (cloud)

### List prices (USD per million tokens, checked 2026-11-26)

| Model | Input | Cache write (5 min) | Cache read | Output | Source |
|---|---|---|---|---|---|
| Claude Opus 5.5 | $4 | $5 | $0.20 | $20 | [claude-pricing] |
| Claude Sonnet 5.5 | $2 | $2.50 | $0.10 | $10 | [claude-pricing] |
| Claude Haiku 5.5 (prompt ≤ 100k) | $0.10 | $0.125 | $0.01 | $0.50 | [claude-pricing] |
| Claude Haiku 4.5 | $1 | $1.25 | $0.10 | $5 | [claude-pricing] |
| OpenAI gpt-6.2-sol | $2 | n/a | $0.10 | $10 | [openai-pricing] |
| OpenAI gpt-6-luna | $0.10 | n/a | $0.01 | $0.50 | [openai-pricing] |

Batch is 50% off but useless for interactive chat. Pinning US-only inference (`inference_geo: "us"`) costs 1.1x [claude-pricing].

### Assumed "typical family question"

Example: "How much did we spend on medicines this quarter, and is the latest lab value better than last time?" The model does 3 steps: two tool calls, one follow-up call, then the answer.

- Fixed prefix ≈ 3,300 tokens (system prompt ~1,500 + ~8 tool definitions ~1,500 + 286 tool overhead).
- Step 1 in 3,350 / out ~400 (thinking + 2 tool calls). Step 2 in ~5,250 (adds the call + ~1,500 tokens of tool results) / out ~300. Step 3 in ~6,350 / out ~700 (thinking + answer).
- **Total ≈ 15,000 input, ≈ 1,500 output.** This is an estimate. Thinking tokens are billed as output and vary with effort, so measure the real numbers from `usage` once tools exist.

| Model | Uncached | Cached (cold cache) | Per month at 10 questions/day, uncached |
|---|---|---|---|
| Claude Opus 5.5 | **$0.090** ($0.060 in + $0.030 out) | ~$0.063 | ~$27 |
| Claude Sonnet 5.5 | **$0.045** | ~$0.032 | ~$13.50 |
| Claude Haiku 5.5 | **$0.0023** | ~$0.002 | ~$0.70 |
| Claude Haiku 4.5 | $0.023 | n/a | ~$6.75 |
| gpt-6.2-sol / gpt-6-luna | $0.045 / $0.0023 (different tokenizer) | n/a | ~$13.50 / ~$0.70 |

The cached column assumes automatic caching: each step writes the new suffix at 1.25x and reads the earlier prefix at 0.05x. If the system prompt and tools are already warm from a question asked a few minutes earlier, Opus 5.5 drops to ≈ $0.048. A heavy question (a year of lab reports in tool results, 5+ steps) can cost 5-10x more. Keep tool results compact, as aggregates rather than raw rows.

Implication: cost does not force the model choice. Even Opus 5.5 is under 10 US cents per typical question. Haiku 5.5 is cheap enough for routing or a "quick answer" tier.

## 5. Local models: multi-step tool calling on consumer hardware

Best public primary data: **Berkeley Function Calling Leaderboard (BFCL) V4**, last updated 2026-04-12 [bfcl], [bfcl-csv]. Its multi-turn category tests sequential, stateful function calls, which is the closest match to Almirah's "query, look, query again" pattern [bfcl-readme].

| Model (mode) | Size class | Overall | Multi-turn |
|---|---|---|---|
| Claude Opus 4.5 (FC) | cloud | 77.47% | 68.38% |
| Claude Haiku 4.5 (FC) | cloud | 68.70% | 53.62% |
| GLM-4.6 (FC, thinking) | open-weight, datacenter-scale | 72.38% | 68.00% |
| Qwen3-32B (FC) | 32B dense | 48.71% | 47.87% |
| Qwen3-8B (FC) | 8B | 42.57% | 41.75% |
| Qwen3-14B (FC) | 14B | 41.03% | 34.75% |
| Qwen3-30B-A3B-Instruct-2507 (FC) | 30B MoE, 3B active | 41.39% | 30.00% |
| Qwen3-4B-Instruct-2507 (FC) | 4B | 35.68% | 22.12% |
| Llama-3.3-70B-Instruct (FC) | 70B | 31.90% | 21.50% |
| Gemma-3-4b-it (prompt) | 4B | 19.62% | 0.38% |

(Size class is taken from the model name. "Consumer hardware" here means roughly ≤32B parameters, quantised. VRAM needs were not checked.)

Reading:

- At consumer sizes, the best local results reach about 70% of a frontier cloud model's multi-turn score. Multi-step chains will fail noticeably more often (wrong tool, wrong arguments, stopping early). Open-weight models that match the cloud models (GLM-4.6) are not consumer-hardware models.
- BFCL lags the model releases. Ollama's "tools" catalogue now lists newer tool-capable models (for example `qwen3.8` 27B, `nemotron-3.5-lightning` 30B MoE/3B active, `mimo-v2.6` 9B) [ollama-tools] that are **not** in the BFCL snapshot. Their tool-calling quality is unmeasured here.
- Ollama tool-calling details: the native `/api/chat` supports tools and streaming tool calls. You must accumulate `thinking`, `content` and `tool_calls` chunks and send them back with the results [ollama-tools-doc]. The OpenAI-compatible `/v1` supports `tools` but not `tool_choice` [ollama-openai].

Design consequences:

1. Keep the tool surface small and coarse: a few typed query tools that return aggregates, not many fine-grained ones. This helps local models most and also lowers cloud cost.
2. Cap steps (`isStepCount(5)` or similar) and validate tool inputs with Zod. Treat validation failures as tool errors the model can retry.
3. Build a small eval: about 20 synthetic family questions with expected tool calls, using no real personal data. Run every provider through it before calling local mode "supported".

## Sources

- [aisdk-tools]: AI SDK, Tools and tool calling. https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling
- [aisdk-providers]: AI SDK, Providers capability table. https://ai-sdk.dev/providers/ai-sdk-providers
- [aisdk-registry]: AI SDK, Provider and model management. https://ai-sdk.dev/docs/ai-sdk-core/provider-management
- [aisdk-anthropic]: AI SDK, Anthropic provider. https://ai-sdk.dev/providers/ai-sdk-providers/anthropic
- [aisdk-ollama]: AI SDK, Ollama community providers. https://ai-sdk.dev/providers/community-providers/ollama
- [aisdk-compat]: AI SDK, OpenAI-compatible providers. https://ai-sdk.dev/providers/openai-compatible-providers
- [npm-ai]: https://registry.npmjs.org/ai/latest
- [npm-anthropic]: https://registry.npmjs.org/@ai-sdk/anthropic/latest
- [npm-ollama]: https://registry.npmjs.org/ai-sdk-ollama/latest
- [cf-v7]: Cloudflare changelog, "Agents SDK packages support AI SDK v6 and v7" (2026-07-23). https://developers.cloudflare.com/changelog/post/2026-07-23-ai-sdk-v6-v7-support/
- [cf-aisdk]: Cloudflare, Workers AI with the AI SDK. https://developers.cloudflare.com/workers-ai/configuration/ai-sdk/ and https://developers.cloudflare.com/agents/models/ai-sdk/
- [claude-pricing]: Anthropic, Pricing. https://platform.claude.com/docs/en/about-claude/pricing
- [claude-models]: Anthropic, Models overview. https://platform.claude.com/docs/en/about-claude/models/overview
- [claude-openai]: Anthropic, OpenAI SDK compatibility. https://platform.claude.com/docs/en/api/openai-sdk
- [openai-pricing]: OpenAI, API pricing (standard tier). https://developers.openai.com/api/docs/pricing
- [ollama-tools-doc]: Ollama, Tool calling. https://docs.ollama.com/capabilities/tool-calling
- [ollama-openai]: Ollama, OpenAI compatibility. https://docs.ollama.com/api/openai-compatibility
- [ollama-tools]: Ollama library, models with tools capability. https://ollama.com/search?c=tools
- [bfcl]: Berkeley Function Calling Leaderboard V4. https://gorilla.cs.berkeley.edu/leaderboard.html
- [bfcl-csv]: BFCL overall scores data. https://gorilla.cs.berkeley.edu/data_overall.csv
- [bfcl-readme]: BFCL README. https://github.com/ShishirPatil/gorilla/tree/main/berkeley-function-call-leaderboard
