# Next Prompt

The empty web composer previews all predictions. Tab or Right Arrow fills the draft with the first choice. Press either again to cycle forward, or use Up and Down to switch in either direction. Clicking a choice accepts it directly. After 1.2 seconds the queue collapses, and the same keys still work while the accepted draft is intact. Editing, moving the caret, or pressing Escape leaves prediction navigation. Escape keeps the draft. Up and Down use Paseo's native behavior outside prediction navigation. On touch browsers, Space accepts the preview. Only you send the draft.

Web clients use a scoped overlay on the Paseo composer. If a unique editor cannot be found, a clickable suggestion appears below the conversation. Android previews one suggestion at a time using the native input’s placeholder. The footer offers acceptance, cycling and dismissal. This relies on React Native view internals. When the plugin cannot locate a unique supported input, it shows the suggestion in the footer, as on iOS. Native clients can accept a visible suggestion when the draft changes from empty to one ASCII space. The native API cannot distinguish a pasted space from a keystroke. Typing or accepting hides the suggestion. Clearing the draft restores it without another request. Escape, another turn, a permission prompt, a change to prediction model settings or disconnect clears it.

## Setup

Requires Paseo daemon 0.21.0 or later for subscription cleanup and app 0.20.3 or later for chat footer items. Run `npm ci`, `npm run typecheck`, then `paseo plugin install "$PWD"` in this directory. Allow the plugin on each client. Open Settings → Plugins → Next Prompt to turn prediction off, set the maximum number of suggestions (1–3, default 1), override reasoning effort, or choose a provider and model. Select a waiting caption and preview the effect locally. Web clients default to a perimeter sweep and “Generating an input suggestion…”. Native clients use the waiting caption in the footer. Configuration is shared by clients on this host.

The picker loads enabled providers, selectable models and model-specific reasoning levels from the connected Paseo host. Predictions use separate inference requests and consume the selected provider's quota. Predictions follow the active agent by default. Select a provider and model or override reasoning effort directly in settings. An incompatible model or effort pauses prediction. When changing models without an effort override the selected model uses its default.

- Providers other than Codex and Oh My Pi use a Paseo background agent in the workspace. Permission requests are denied and the agent is archived after prediction.
- Codex uses an ephemeral app-server thread with a read-only sandbox, empty environments, and search, shell, MCP servers, plugins and memory disabled in the request. It requires app-server support for these options.
- Oh My Pi uses print mode with tools, extensions and session persistence disabled.

The plugin sends a rolling conversation excerpt to the selected provider. It budgets 2K tokens for the initial request, 4K for recent instructions, 6K for replies and 2K for tool status, file paths and selected error lines. It reserves 2K for instructions and formatting. These limits use o200k_base. Additional CLI overhead can exceed the context budget. Independent requests can benefit from shared text prefixes. The plugin has no access to the live agent’s cache key. The CLI supplies its own context. Each watched turn has a 15-second deadline. Two predictions can run concurrently per host. A timeout can still consume tokens. Inspect counts with `paseo plugin logs paseo-next-prompt`. Disable with `paseo plugin disable paseo-next-prompt`.

Interaction logs record displays, cycling, acceptance and dismissal. A subsequent completed turn can be counted as an exact match or an extension when it contains the accepted text. Other edits are counted as unmatched. Logs omit the message bodies.

## Local verification

On 2026-12-17, ten matching short translation tasks per provider ran through the prediction adapters with Luna and low reasoning. Both returned ten suggestions. Codex used 86,851 input tokens including 16,896 cached reads, plus 100 output tokens. OMP used 4,779 input tokens including zero cached reads, plus 134 output tokens. Median elapsed times were 7.49 s and 3.90 s respectively. These were isolated requests with synthetic text. Cache attribution, long-session billing and user acceptance rates require separate measurements.

The Paseo 0.21.5 test host delivered one prediction to two subscribers. Six web clients verified Tab, Right Arrow, click, Escape, typing and emulated touch-browser space handling on the same turn. Native iOS and Android remain unverified.
