# @saifymatteo/pi-decisions

> [!WARNING]
> **Deprecated.** Pi 1.11 supports decision models natively, so this package gets no new features and the pi-extensions collection no longer loads it. It still works on hosts that have Pi's classifier registry.

## Migrate to Pi's native decision models

1. Move each `type: "classifier"` entry from `<agent-dir>/extensions/service-models.json` into the same provider in `<agent-dir>/models.json`. The fields are the same: `id`, `name`, `type`, `api: "openai-decisions"`, `contextWindow`, `input`. Keep the provider's `baseUrl`; set `apiKey` or keep the key in `auth.json`.
2. Put the strength hint in `name` (for example `D3 Nano (balanced, everyday checks)`). `models.json` drops `description`.
3. Remove the classifier entries from `service-models.json`. Keep any `tts` entries there for pi-tts.
4. Uninstall this package: `pi remove npm:@saifymatteo/pi-decisions`.
5. Turn on `codemode` (`"defaultTools": ["+codemode"]` in settings). Scripts call `models.getAvailableOfType("classifier")` and `models.classify(model, { state, questions })`. Extensions call `ctx.modelRegistry.classify()`.

What you give up: the direct `classify` tool, and loading images from local file paths (codemode scripts take base64 image blocks). See Pi's `docs/models.md`, sections "Use decision models" and "Declare decision and image models".

![The classify tool returning a structured triage answer with probabilities](screenshot.png)

*The agent calls `classify` against a configured Decisions endpoint and gets structured answers with per-label probabilities.*

## Purpose and registrations

When configured, registers classifier providers and the `classify` tool (choice/bool/score; JSON state and optional PNG/JPEG/WebP images). No slash commands. Requires Pi's classifier model registry APIs (`findOfType`, `classify`, provider `classifiers`); older hosts may not implement them.

## Configuration and service

Reads the shared `<agent-dir>/extensions/service-models.json` registry and registers every model with `type: "classifier"`. A missing registry is created once as `$schema` plus empty `providers`; with no classifier model nothing registers. Add providers from `examples/service-models.example.json`. An optional one-line `description` per model is shown to the agent as a strength hint in the `model` parameter. Classifier models require `type: "classifier"`, `api: "openai-decisions"`, positive `contextWindow` and `input` capabilities.

Editor validation: set `"$schema": "https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-decisions/schemas/service-models.schema.json"` at the top of the registry. pi-decisions and pi-tts ship identical copies of `schemas/service-models.schema.json`, so either installed package's URL works. The loader ignores `$schema`; the schema is editor help, not a runtime gate.

Use an actual OpenAI Decisions-compatible service at your chosen base URL (POST `decisions` under the versioned base). Generic examples use localhost, not a configured personal server. API keys accept `$ENV` or `${ENV}`; if omitted, credentials fall back to agent `auth.json`. Prefer explicit environment references. No external CLI required.

## Security and limits

Supplied state, questions, and image pixels are transmitted to the selected model service. Never send secrets or treat confidence as a security decision. 30s timeout, no retries/provider fallback; at most four images, 10 MiB each/20 MiB total. Large results use private temp files. Service responses become model-visible. Source caveat: the classifier rejects an empty API key despite helper support for keyless access; use a nonempty configured key. The adapter also uses default fetch redirect behavior; use trusted endpoints.

## Tests

From the monorepo root with its existing test dependencies available:

```sh
node --test packages/pi-decisions/test/*.test.mjs
```

Tests use the shared test-only TypeScript/VM loader, fixtures, and host/service stubs. They do not prove compatibility with a live host, CLI, or model service.

## Running locally

From the monorepo root:

```sh
pi -e ./packages/pi-decisions
```

Node >=24; host imports are peers, not bundled dependencies. Load only one copy: for an isolated session use `--no-extensions` with explicit `-e` paths so the original live extension is not also discovered. Set `PI_CODING_AGENT_DIR` to a disposable agent directory before launch; unset means the normal `~/.pi/agent` fallback. Extension config continues to resolve there, never relative to this package.

Examples are manually authored, sanitized reference documents, not runtime defaults. Review and manually create only the needed files in the isolated agent directory; do not copy live credentials or endpoints. No example is automatically loaded or copied. Loading an extension grants Pi-process OS permissions. Licensed AGPL-3.0-only; see [NOTICE.md](NOTICE.md).
