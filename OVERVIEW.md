# Next Prompt

Next Prompt predicts one to three likely follow-up user messages after each completed agent turn and previews them directly in the composer. You review, cycle through, and accept suggestions manually; the plugin never sends a prompt on your behalf.

## How it works

On desktop and web clients, an empty composer displays the predicted suggestions inline. Press Tab or Right Arrow to fill the draft with the first suggestion, press again to cycle forward, or use Up and Down to switch between suggestions. Click a choice to accept it immediately. After 1.2 seconds the list collapses while keeping keyboard navigation active as long as the accepted draft is unchanged. Editing, moving the caret, or pressing Escape exits prediction navigation while keeping the draft. On touch browsers, Space accepts the preview.

Web clients attach a scoped overlay to Paseo's composer. If a unique editor cannot be located, a clickable suggestion renders in the chat footer below the conversation. On Android, the plugin previews one suggestion at a time through the native input placeholder and provides accept, cycle, and dismiss actions in the footer; when a unique supported input cannot be found, it falls back to the footer (matching iOS behavior). Native clients can accept a visible suggestion when an empty draft changes to a single ASCII space. Typing or accepting hides the preview; clearing the draft restores it without making another inference call. Escape, a new turn, a permission prompt, a model setting change, or a disconnect clears the active suggestion.

## Setup

Requires Paseo daemon 0.21.0 or later and Paseo app 0.20.3 or later. Because the server bundles a runtime dependency (`gpt-tokenizer`), managed installations run `npm ci --omit=dev --ignore-scripts` using the committed lockfile; `npm` must be available on the daemon host PATH.

Open **Settings -> Plugins -> Next Prompt** to enable or disable prediction, configure the maximum number of suggestions (1–3, default 1), choose a provider and model, override reasoning effort, or select the waiting indicator effect and caption. Settings are stored per host and shared across clients connected to that host.

## Capabilities, data access, and limits

- **Provider routing**: Predictions follow the active agent's provider, model, and reasoning effort by default, or use an explicit provider/model override from settings. An incompatible model or reasoning effort pauses prediction and reports a warning.
  - Providers other than Codex and Oh My Pi run a Paseo background agent in the workspace with all tool permissions denied, and archive the helper agent once finished.
  - Codex runs an ephemeral `codex app-server` thread in a temporary directory with a read-only sandbox, empty environments, and web search, shell, MCP servers, plugins, and memory disabled.
  - Oh My Pi (`omp`) runs in print mode with tools, extensions, rules, skills, and session persistence disabled.
- **Data sent to model providers**: After a completed interactive turn, the daemon reads the conversation timeline and sends a token-budgeted JSON excerpt (using `o200k_base`: up to 2K tokens for the initial user request, 4K for recent user messages, 6K for assistant replies, and 2K for non-read tool status, edited file paths, and filtered error lines) to the configured prediction provider. Each prediction uses a separate inference request, consumes that provider's quota, has a 15-second timeout, and is limited to two concurrent predictions per host.
- **Logging**: Interaction events (shown, cycled, accepted, dismissed) and follow-up match categories (exact, extended, unmatched) are logged to the plugin log without recording message text.
- **Limitations**: Inline composer overlays on web and placeholder previews on Android rely on host view structure and fall back to the chat footer if Paseo's internal markup changes. Native iOS and Android clients have not been verified on physical devices.
