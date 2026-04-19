# opencode-openai-quota-sidebar

OpenCode TUI plugin that shows your OpenAI quota usage in the session sidebar.

This package is independent from `opencode-mystatus`. You can use both together, but this plugin does not depend on that package.

## What it shows

- OpenAI account label with masked email
- Plan name
- Remaining quota bars for the OpenAI usage windows
- Reset countdowns
- Last successful refresh timestamp
- Manual refresh from the sidebar or slash command

The plugin fetches on first render and refreshes every 2 minutes. Within one running OpenCode instance it uses a shared in-memory cache, so multiple sessions do not spam duplicate requests.

## Refresh controls

- Sidebar button: `[R]`
- Slash command: `/refresh-openai-quota-sidebar`
- Alias: `/refresh-quota-status`

While a refresh is running, the bottom-left status badge changes to `Refreshing...`.

## Installation

Add the plugin to your `tui.json`:

```json
{
  "$schema": "https://opencode.ai/tui.json",
  "plugin": ["opencode-openai-quota-sidebar"]
}
```

Restart OpenCode after installing.

## Usage

Open any session and look at the session sidebar. The plugin does not render on the home screen.

Notes:

- It only appears in normal OpenCode sessions
- The plugin uses a shared in-memory cache per running OpenCode instance

## Data sources

- Reads OpenAI auth from `~/.local/share/opencode/auth.json`
- Calls `https://chatgpt.com/backend-api/wham/usage`

## Notes

- OpenAI only for v1
- No disk cache
- No data is persisted beyond OpenCode's normal auth storage

## License

MIT. See `LICENSE`.

This package also includes attribution for MIT-licensed upstream material in `THIRD_PARTY_NOTICES.md`.
