# Pixel Office for Orca

A pixel-art office in an [Orca](https://github.com/stablyai/orca) side panel. Every agent you run in Orca
(Claude Code, Codex, Antigravity and the rest) is a character, and every project gets its own room.

Built on [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) v1.6.0 by Pablo De Lucca (MIT).
The office, characters, furniture and layout editor come from Pixel Agents. This fork adds the Orca plugin.

## What you see

- **A character per agent.** It types while the agent edits or runs commands, reads while it searches,
  shows `?` when it waits for you and `!` when it is blocked. A finished agent leaves its desk and rests in
  its project room.
- **A room per project.** Rooms open by themselves, get one desk per working agent and fold into a small
  closed room after about ten quiet minutes. They reopen when an agent starts again.
- **Account badges.** Each character wears the colour of the Orca account it runs on, labelled by tool and
  letter ("Codex A", "Codex B"), or "Claude default" for Orca's system default login.
- **A limits board on the wall.** The 5-hour and weekly usage of every Orca account at once, not only the
  active one.
- **The view fits itself.** All rooms stay in view as they open and fold, until you zoom or drag.

The Pixel Agents layout editor still works for decorating. Automatic desks only go on empty floor inside a
project's room.

## Install

From GitHub (Orca installs the newest `vX.Y.Z` release, pinned to its commit):

```sh
orca plugin install LielinaH/orca-pixel-office
```

[LielinaH/orca-pixel-office](https://github.com/LielinaH/orca-pixel-office) holds only the built plugin, so
Orca's community catalog can list it. The source and tests live here.

Orca shows what the plugin asks for and the command to approve it. Then open the **Pixel Office** panel in
Orca's right sidebar.

From source:

```sh
git clone https://github.com/LielinaH/pixel-office-orca
cd pixel-office-orca
npm install
npm run build:plugin          # writes office/plugin/panel/index.html
orca plugin dev load office/plugin
```

## What it can access

The manifest asks for `workspace:read`, `agent:read` and its own storage, and runs a trusted worker so it
can read account limits.

- The worker lists workspaces and agents through Orca's host API, and records only the kind of each tool
  call (edit, read, run, other). It never keeps tool input or output.
- For account badges and limits it runs two fixed read-only commands, `orca account list --json` and
  `orca terminal list --json` (no shell, 8 second timeout, 1 MiB cap), and reads Orca's pane-to-account map.
- Only an allowlist crosses into the panel: opaque ids, project folder names, agent kind, state, tool kind,
  account nickname and usage percentages. Paths, emails, prompts, task titles and terminal output are
  dropped in the worker, and labels that look like paths, emails or URLs are rejected.
- No network calls. The panel is a single offline HTML file.
- Account polling runs only while a Pixel Office panel is open, and stops within 30 seconds of closing it.

## Not included

The Pixel Agents embedded terminal, phone view and music player are left out: Orca already has terminals,
and the panel stays quiet. Agents on a paired remote Orca server are not shown yet, because Orca's plugin
API only lists agents on the machine the plugin runs on.

## Development

```sh
npm test                      # all suites
npm run build:plugin
orca plugin dev reload office/plugin
```

Orca-only changes sit behind `isOrcaRuntime` or `__ORCA_BUILD__`, so the Pixel Agents VS Code extension and
CLI builds are unchanged. That keeps upstream merges small.

## License

MIT. See [LICENSE](LICENSE). Pixel Agents is copyright Pablo De Lucca.

The pixel font is FS Pixel Sans Unicode by NZWStudios2024, under the SIL Open Font License 1.1. The panel
ships it as WOFF2 and carries both license texts.
