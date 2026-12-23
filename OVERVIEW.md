# Next Prompt

Next Prompt predicts one to three likely follow-up user messages after each completed agent turn and previews them directly in the composer. You review, cycle through, and accept suggestions manually; the plugin never sends a prompt on your behalf.

## How it works

On desktop and web clients, an empty composer displays the predicted suggestions inline. Press Tab or Right Arrow to fill the draft with the first suggestion, press again to cycle forward, or use Up and Down to switch between suggestions. Click a choice to accept it immediately. After 1.2 seconds the list collapses while keeping keyboard navigation active as long as the accepted draft is unchanged. Editing, moving the caret, or pressing Escape exits prediction navigation while keeping the draft. On touch browsers, Space accepts the preview.

Web clients attach a scoped overlay to Paseo's composer. If a unique editor cannot be located, a clickable suggestion renders in the chat footer below the conversation. On Android, the plugin previews one suggestion at a time through the native input placeholder and provides accept, cycle, and dismiss actions in the footer; when a unique supported input cannot be found, it falls back to the footer (matching iOS behavior). Native clients can accept a visible suggestion when an empty draft changes to a single ASCII space. Typing or accepting hides the preview; clearing the draft restores it without making another inference call. Escape, a new turn, a permission prompt, a model setting change, or a disconnect clears the active suggestion.

## Setup

Requires Paseo daemon 0.21.0 or later and Paseo app 0.20.3 or later. Managed installations install `gpt-tokenizer` and `smol-toml` from the lockfile. The daemon host needs `npm` on its PATH.

In **Settings → Plugins → Next Prompt**, keep **Follow current agent** or choose a prediction model in the existing **Agent and model** picker. You can override reasoning effort, set the suggestion limit (1–3, default 1), and choose the waiting effect and caption. Connected clients share the host's settings.

**Use existing API** is the default connection. For Codex and Claude, the plugin uses the daemon host's existing API configuration. You only need to select a model. Each prediction uses the selected model ID without another catalog lookup, CLI process, or helper agent. Your gateway must support the chosen model and reasoning effort.

| Provider | Host configuration | Direct request |
|---|---|---|
| Codex | `$CODEX_HOME/config.toml`, defaulting to `~/.codex/config.toml`. The current or selected profile's `model_provider` selects a `[model_providers.*]` entry with `base_url`, `wire_api = "responses"`, and either `experimental_bearer_token` or a process variable named by `env_key`. | Appends `/responses` to the configured API path. Accepts streaming or JSON responses. |
| Claude | `$CLAUDE_CONFIG_DIR/settings.json`, defaulting to `~/.claude/settings.json`. Uses `ANTHROPIC_BASE_URL` and either `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY` in `env`. | Uses `/v1/messages` with Bearer or `x-api-key` authentication. |

- Direct requests use host user settings only. Workspace overrides and interactive login credentials are ignored. Credentials stay on the server. When you pick a provider, settings show the detected API and gateway origin. Detection does not send a test request.
- The connection requires HTTPS or loopback HTTP. The plugin checks for configuration changes before each prediction. Key rotations written to the same gateway by tools such as CC Switch take effect on the next turn. During a plugin session, changing the scheme, host, or port pauses direct requests to that provider until you confirm the new gateway in settings. The first valid configuration after a restart sets the initial origin.
- Direct requests never follow redirects, retry, or switch routes on failure. Choose **Original** if you use an interactive login or your gateway configuration is missing or incompatible. Codex runs an ephemeral `codex app-server` thread. Claude uses a Paseo background agent with tool permissions denied.
- All other providers keep their original behavior. Oh My Pi uses `omp --print` with tools and persistence disabled. The remaining providers run a background agent and archive it after completion.

## Data access and limits

- After an interactive turn, the plugin sends the initial request, recent user messages, assistant replies, and selected tool status, which can include file paths and error lines. Direct prediction reads the latest page and, if needed, the opening page. The conversation JSON is capped at 1,024 `o200k_base` tokens. Older constraints may be omitted. Instructions and protocol overhead are extra, and actual billed usage depends on the gateway. Original mode keeps the existing budgets of 2K tokens for the initial request, 4K for recent user messages, 6K for assistant replies and 2K for tool status.
- Predictions have a 15-second timeout and a limit of two concurrent requests per host. Direct requests offer no tools. Truncated, refused or tool-calling responses never produce suggestions.
- Logs include the route, model, timing, available usage counts and interaction metrics. They omit message text, credentials and raw gateway errors.
- Web overlays and Android placeholders depend on host view structure and fall back to the chat footer. Native iOS and Android have not been verified on physical devices.
