# Live office agents

`worker.ts` uses the Orca host API (`host.call('workspace.list', {includeStatus:true})`, then
`host.call('agents.list', {workspaceId})`). Status events trigger a bounded 250 ms refresh, so a continuous
stream cannot postpone updates forever. The after-tool hook looks only at `tool`, maps it to
edit/read/run/other, and returns nothing that changes the hook chain. It keeps no input or output.

The panel uses `window.orca.plugin.request('office.snapshot')` and `plugin.on('office.update')`. Snapshots
renew a per-panel 30 second lease every 10 seconds; `office.close` releases it. Account commands and API
polling run only while a lease exists. Account reads run in the background, so the office draws at once even
when the CLI is slow, and a panel shown again gets the last office straight away. A failed host read keeps
the last complete office, and a failed account read keeps the known badges.

Only the `OfficeSnapshot` allowlist in `types.ts` crosses the worker boundary. Labels reject paths, email
addresses, URLs and control characters, and are capped at 40 characters. Workspace IDs that contain paths
are used unchanged inside the worker and replaced by stable opaque IDs in panel messages.

In the panel, `OrcaAgentMessages` turns snapshots into the Pixel Agents core lifecycle, seat, tool, status and
identity messages, and `planOfficeRooms` owns room geometry and seats. The core schema has optional account
badge and seat-release fields; the VS Code and CLI builds behave as before when they are absent.

Run `npm test` and `npm run build:plugin`.
