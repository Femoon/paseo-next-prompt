# Next Prompt

Next Prompt previews up to three possible follow-up messages in the Paseo composer after an agent finishes a turn. Accepting a suggestion fills the draft. You can edit it before sending. The plugin never sends a message for you.

## Using suggestions

Leave an open chat’s composer empty. Predictions run for completed interactive turns with a subscribed client. Background agents, child agents and automated prompts are skipped. The model can decline to suggest anything.

- **Desktop and Web** — Click a suggestion or press Tab or Right Arrow to accept it. Press again to cycle forward, or use Up and Down after accepting. Editing, moving the caret or pressing Escape ends navigation and keeps the draft.
- **Touch browsers** — Tap a suggestion or enter a space to accept the preview.
- **Native apps** — Android can preview a suggestion in the input placeholder. iOS shows suggestions in the chat footer. Tap to accept or enter a single space in an empty composer while a suggestion is visible.

The Web overlay and Android placeholder depend on the host’s view structure. If the editor cannot be identified, the plugin falls back to the chat footer. Physical iOS and Android devices have not been verified.

## Setup

Requires Paseo daemon 0.21.0 or later and app 0.20.3 or later. The daemon host needs npm on its PATH. During Git installation, Paseo uses the committed lockfile to install the tokenizer and configuration parser with lifecycle scripts disabled.

In **Settings → Plugins → Next Prompt**, keep **Follow current agent** or choose a provider and model under **Agent and model**. Settings are shared by clients connected to the same host. Predictions start enabled with one suggestion. You can disable them, request up to three suggestions, choose a reasoning effort, or customize the waiting indicator. Automatic effort limits reasoning to `low` when supported.

**Use existing API** is the default for Codex and Claude. The plugin reads configuration from the daemon user’s home or an absolute configuration directory. The gateway must support the selected model and reasoning effort.

| Provider | Required host configuration |
| --- | --- |
| Codex | In `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`), the selected profile or global `model_provider` must reference a provider with `base_url`, `wire_api = "responses"` and either `experimental_bearer_token` or `env_key` naming a daemon environment variable. |
| Claude | In `$CLAUDE_CONFIG_DIR/settings.json` (default `~/.claude/settings.json`), set `ANTHROPIC_BASE_URL` and either `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY` under `env`. |

Direct requests use the Responses or Messages API. They ignore workspace overrides and interactive sign-ins. Settings show the detected gateway origin without sending a test request. Direct connections require HTTPS or loopback HTTP. The first valid configuration after a plugin restart establishes the origin. During that session, a scheme, host or port change pauses predictions until you confirm the new origin. Key changes at the same origin take effect on the next request. Direct requests never follow redirects, retry or switch routes on failure.

Choose **Original** for interactive sign-in or an incompatible gateway. Codex requires an authenticated `codex` CLI and uses an ephemeral thread. Providers other than Codex and Claude always use the original route. Oh My Pi requires `omp` on the host. Claude in original mode and remaining providers use a configured Paseo background agent that is archived after use.

## Data access and limits

- Each prediction can incur additional provider charges. The selected provider receives the opening request, recent user and assistant messages and selected tool details, which may contain file paths and error lines. Choosing a different prediction provider can send this context to a different service.
- Direct mode limits conversation data to 1,024 tokens using `o200k_base`. Original mode allows up to 15,500 tokens. Instructions and protocol overhead are extra. Earlier details can be omitted.
- The plugin disables or denies tools for predictions. It discards incomplete responses, refusals and tool calls. Each host allows two active predictions with a 15-second deadline. Late results are ignored.
- The daemon logs random request and subscription IDs, model, route, timing, available usage counts, failure categories and suggestion interactions. To measure acceptance, the plugin compares the last accepted suggestion with the next user message. It logs the match category and omits message text, candidate text, credentials and raw gateway errors.
