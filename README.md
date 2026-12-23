<img src="assets/icon.png" alt="" width="80" height="80" align="right">

# Next Prompt for Paseo

[简体中文说明](OVERVIEW.zh-CN.md) · [Configuration and data access](OVERVIEW.md)

Next Prompt suggests up to three ways to continue a conversation after an agent finishes a turn. Pick a suggestion to put it in the composer, edit it, and send it when ready. **The plugin never sends a message for you.**

![Web preview with three suggested follow-ups to a sample search bug fix](assets/screenshot.png)

The example shows the Web overlay with sample messages and the suggestion limit set to three. The default is one.

## Install from GitHub

Use Paseo daemon 0.21.0 or later and app 0.20.3 or later. Enable plugins on the daemon host and make sure npm is on its PATH. Paseo plugins run as trusted code. Review the [data access details](OVERVIEW.md#data-access-and-limits) before enabling predictions.

```sh
paseo plugin add git:Femoon/paseo-next-prompt
paseo plugin ls paseo-next-prompt
```

Look for `running`. This fork shares the runtime ID `paseo-next-prompt` with the upstream plugin. Use one installation per host.

## Choose a connection

Open **Settings → Plugins → Next Prompt**. Settings apply to all clients on that host.

| If you use | Choose | Requirements on the daemon host |
| --- | --- | --- |
| Codex or Claude with an API key | **Use existing API** (default) | A [compatible provider configuration](OVERVIEW.md#setup) and model |
| Codex or Claude with interactive sign-in | **Original** | An authenticated Codex CLI or a configured Claude provider in Paseo |
| Another provider | The plugin uses the original route automatically | A working provider in Paseo, or the `omp` CLI for Oh My Pi |

Predictions are enabled by default. They can send the opening request, recent messages and selected tool details to the chosen provider and incur usage charges. Turn off **Predict next prompt** to stop them. A failed direct request does not switch providers or routes.

## Try it

Finish a turn in an open chat and leave the composer empty. The model can decline to suggest a follow-up. On desktop or Web, press **Tab** or **→** to accept a preview. Press again to cycle through alternatives. **Esc** exits and keeps the draft. On mobile, tap a suggestion or use the footer controls.

If suggestions are missing, check the selected connection and any gateway confirmation in settings. In the daemon log, use `requestId` to match a `prediction.request` with its `prediction.finished` result. A result of `no_prediction` means the model declined. A `prediction.skipped` event can explain why a request never started.

## Develop locally

Use a recent Node.js release and npm. From the repository root, run the following checks before loading the folder into a development daemon.

```sh
npm ci --ignore-scripts
npm test
npm run typecheck
paseo plugin add "$PWD"
```

After changes, run `paseo plugin reload paseo-next-prompt`. Tests use synthetic data, local HTTP servers and mock CLIs. Git installations use the committed npm shrinkwrap and install only production dependencies with lifecycle scripts disabled.

The Web and native UI live in `client/`, prediction logic in `server/`, and settings and RPC contracts in `shared/`. See the [architecture notes in Chinese](docs/architecture.zh-CN.md) for cancellation, filtering and diagnostic events.

## License and attribution

[MIT](LICENSE). This fork builds on [OiAnthony’s Next Prompt](https://github.com/OiAnthony/paseo-next-prompt).
