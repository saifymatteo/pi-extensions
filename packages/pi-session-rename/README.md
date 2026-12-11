# pi-session-rename

![Generated session title in the footer and terminal title](screenshot.png)

*After the first prompt, the session gets a generated title. It appears in the footer and in the terminal tab title.*

Automatically title main interactive sessions from the first submitted prompt and optionally mirror the name to a Herdr tab. Manual names take precedence. By default the title comes from the first prompt; set `trigger` to `latest` to retitle whenever the topic changes. When every model fails, the prompt itself becomes the title.

## Running locally

From the monorepo root:

```sh
pi -e ./packages/pi-session-rename
```

**Warning:** this extension uses your existing Pi resources and settings unless you load it in an isolated home (see the root README). Do not load two copies of the same extension (for example an older standalone file alongside this package): commands and hooks can duplicate. The package never installs or relocates personal settings.

## Commands and shortcuts

Submit a real prompt (including `/skill:name args`) in a main TUI session to trigger generation.

- `/session-rename now`: title the session from the latest prompt. This replaces a manual name and gives naming back to the extension.
- `/session-rename settings`: edit `trigger` and `timeoutSeconds` in the global file.

With `trigger: "first"` (default), an existing title or a manual name stops further requests. With `trigger: "latest"`, every prompt asks the model whether the topic changed and retitles if so (one request per prompt); a manual name still stops it.

## Settings and storage

Reads `<agent-dir>/extensions/session-rename.json` on each request, where `<agent-dir>` is `PI_CODING_AGENT_DIR` or `~/.pi/agent`. Expected keys: `model` and optional `fallbackModels`, each entry `{"provider", "id", "thinking"?, "baseUrl"?}` (the pi-blackhole model shape). `thinking` is off/minimal/low/medium/high/xhigh/max, default `low`. An entry with `baseUrl` is called directly over the OpenAI Chat Completions API with the `auth.json` credential for its provider (`key`, else `access`; none means keyless), so providers registered by other extensions (e.g. 9router) work without those extensions loaded; `thinking` is sent as `reasoning_effort` capped at `high`. Other entries go through Pi's model registry. Entries are tried in order: when a reply fails (an error, a timeout, cut off by the token limit, or not title JSON), the next entry is asked. `timeoutSeconds` (default 60) is the limit for each entry. When all fail, one warning appears and, if the session has no title yet, the prompt becomes the title. With thinking on, a request may use up to 4,096 output tokens so reasoning models have room to finish. Legacy `"provider/model-id"` strings, `fallbacks`, and a top-level `thinking` default still load. A missing file is created once with only the `$schema` line. That line points editors at `schemas/session-rename.schema.json` and is ignored at runtime.

```json
{
  "$schema": "https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-session-rename/schemas/session-rename.schema.json",
  "model": { "provider": "my-router", "id": "some/model:free", "baseUrl": "https://router.example/v1", "thinking": "low" },
  "fallbackModels": [{ "provider": "openrouter", "id": "openrouter/free", "thinking": "off" }]
}
```
 There is no implicit model default and no personal configuration is bundled. Herdr recovery state stays at `~/.pi/herdr-tab-state.json` even with a custom agent directory. Uses `HERDR_ENV=1` and `HERDR_TAB_ID` for tab mirroring.

## Privacy and operations

Sends up to 4,000 prompt characters and the current generated title to the configured provider using Pi credentials (the `auth.json` entry for `baseUrl` entries); never assistant/tool output. Each model request has a `timeoutSeconds` deadline (default 60) and may incur cost. Writes session name/ownership entries (a generated title's entry also records `model`, the configured `provider/id` that answered, and `served`, the model a router actually used when it differs), watches the session file, and may invoke the external `herdr` executable to rename/restore tabs. Recovery state contains original tab labels. Isolation of the agent directory alone does not isolate the fixed Herdr state path; unset Herdr variables when testing.

## Compatibility

Node.js >=24 for development checks; run extensions through Pi's TypeScript loader. Host imports are wildcard peers, not bundled runtime copies. Only main `tui` sessions run; `PI_ORCHESTRATOR_CHILD=1`, `PI_SUBAGENT=1`, and `PI_CHILD=1` disable the factory. Entries without a `baseUrl` require Pi model registry/streaming APIs. Herdr support is optional and requires its CLI. No settings file is moved beside the packaged source.

See [NOTICE.md](NOTICE.md) for provenance. Tests use the monorepo's TypeScript dev dependency and VM loader; they do not contact services or write to user-home resources.
