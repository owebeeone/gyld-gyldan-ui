# Gyld on Gyldan UI

A Gryth workspace for browsing Gyld on Gyldan, creating child handles, and
creating or editing tasks and documents. The viewer connects to a mounted
Gyld project through Glade.

## Development setup

Use Node 22.18 or newer. Materialize the ChopStitch workzone and follow the
dependency setup in its `chopstitch-ui/README.md`. This app uses that installed
set of Gryth, GRIP, Glial, React, and Vite dependencies.

```sh
npm run setup -- /path/to/chopstitch-wz/chopstitch-ui
npm run check
npm test
npm run build
npm run dev -- --port 5174
```

For an existing ChopStitch dependency link, `npm run postsetup` installs the
viewer’s pinned Graphviz package.

Open the loopback address printed by Vite. The viewer shows a connection
state until the gateway mounts a Gyld project.
Open **Settings** from the Gryth launcher for theme, desktop scale, and
font scale.

## Connect a live project

Start the Glade node and supplier using the
[Gyld client setup](../gyld-gyldan-db/glade-api/README.md). The supplier selects
the project and handle and enforces assignment permissions. Set the viewer
environment and start the development server.

```sh
export GYLD_UI_GLADE_NODE=ws://127.0.0.1:PORT
export GYLD_UI_GLADE_KEY_FILE=/private/path/gyldan-channel.key
export GYLD_UI_TOKEN="$(openssl rand -hex 32)"
npm run dev -- --port 5174
```

Enter the browser access token, then choose **Connect**. For trusted local or
SSH-forwarded development, use `GYLD_UI_LOCAL_ACCESS=1` with
`GYLD_UI_TOKEN` unset. Keep the Glade key file outside the files served by
the viewer.

The gateway finds the debug supplier binary in the sibling
`gyld-gyldan-db/glade-api/target/debug` directory. Override it with
`GYLD_UI_GLADE_BIN` when using another build. Optional settings are
`GYLD_UI_GLADE_SHARE` for the share name and `GYLD_UI_ROLES` for dropdown
values such as
`[{"id":"ROLE_UUID","label":"Builder"}]`.

**Open live Tasks** and **Open live Documents** list project records from the
current desktop's active handle. Choose a record by title or UUID to open its
viewer and editor in a separate pane. Reopening a record on the same handle
reveals the existing pane. The list retains its filters and paging. Use
**New live task** or **New live document** to open a new editor. The record
pane shows the committed revision and offers editing where the supplier permits it.
**New Document** offers Document, Requirements, Design, Plan, Instructions,
and Note. For Requirements, add a description and the initial requirements
in the order you want them shown. The renderer follows that order and displays
each linked requirement's acceptance criteria, priority, and status.

Inherited tasks show small tags for their earlier registered handles. Click a
tag to switch the current desktop to that handle. An asterisk marks a task
whose contents differ from its nearest visible ancestor. Task details show
the full **Present in** list. It uses the parent versions visible to the
desktop's selected handle, including the captured parent of a COW handle.

**Handle Explorer** shows the project's handles as a parent–child graph. It
highlights the current desktop's handle and lets you switch by clicking a node.
Right-click a node or press **Shift+F10** for **Open** and **Create child handle**.
**Create child handle** selects that node as the parent and opens the form on
the current desktop.
**Folder Explorer** shows the active handle's folders and their parent links.
Click a node to open it in the desktop's **Folders** tab. Both explorers open
in the navigation area by default.
Each folder node counts its direct visible members by type. A filed
Requirements document counts under **Requirements**.
Click a type entry inside a node, such as **Designs**, **Requirements**, or
**Plans**, to open that folder's matching entries in **Folder Results**.
The results open below the explorer when its unobscured pane has enough unused
space; otherwise they open as a tab. An already split explorer uses tabs.
Folder titles and the rest of the node keep the existing **Folders** action.
Right-click a folder node or press **Shift+F10** for **Open folder**,
**Create subfolder**, and **Remove folder**. Removal requires confirmation
and applies to empty folders in the active handle.

Click the current handle in the toolbar to open **Handles**, then choose a
handle for that desktop. Gryth starts each desktop on the configured handle.
Opening the base viewer URL in a new tab or browser starts a private viewer
session. Reloading the tab keeps its session. Use **Copy session link** to
open the same session elsewhere. Tabs using that link share the active handle
for each Gryth desktop. They connect to the project using their own access
credentials.

Graphviz DOT diagrams render as SVG in sectioned documents. **Edit document**
shows a preview alongside the source field, and **Graphviz DOT source** shows
the saved source in the document view.
On a writable connection, choose **New handle** to add a named child of the
active handle. Select **Overlay** to follow parent changes or **Copy-on-write
(COW)** to start from the parent's view at creation. The child appears in the
project’s list with its saved type.
Folders displays project-related folders and their visible members. Sessions,
Concepts, Activity, and Release checklist read the same scoped handle through
the viewer gateway. Activity shows published work item outputs. Release
checks reflect the project's requirements and recorded verifications.

**Concepts** loads the schema visible on the active handle and lists each
concept's direct parents. Choose **Graph view** to inspect inheritance and
typed reference relationships. Selecting a concept brings its direct neighbors
together and shows its parents, subtypes, and reference fields in both directions.
For live Concepts updates on a Glade mount, set `GYLD_UI_CONCEPTS_GLADE_SHARE`
to the watch supplier's share and `GYLD_UI_CONCEPTS_GLADE_NODE` to its node.
The panel renders the graph as soon as the
snapshot arrives, then applies committed schema updates and provenance on its
own read stream. [Provision the Glade watch supplier](../gyld-gyldan-db/glade-api/README.md#call-the-api).
The other panes can load as soon as the catalog connects. Set
`GYLD_UI_WORKSPACE_GLADE_SHARE` and optionally `GYLD_UI_WORKSPACE_GLADE_NODE`
when the selected reader supports `workspace.watch`. Its change frames refresh
the catalog panes on that handle. The workspace and Concepts watch settings
can name the same read share when it supports both operations.
Use **Show all concepts** to return to the overview. Zoom or fit the graph with
its toolbar and drag the background to pan.

Use **New folder** at the project level or inside a folder. Drag a task,
document, or session onto a folder in **Folders** or **Folder Explorer**, or use
the filing controls in **Folders**.
Starting in an existing folder moves that membership to the chosen folder.
Starting in a project list adds a membership while preserving existing ones.

Returning to a desktop reuses its last loaded view while Gyldan refreshes
the visible panes. The browser keeps a bounded IndexedDB cache of committed
reads for the authorized desktop and handle selection. Clearing site data
removes those snapshots.

## Development inspection

For paired MCP inspection, provision an isolated Assistance node with the
ChopStitch workzone's `glial-assistance-mcp` tool. Use a free loopback port
separate from the Gyld data node.

```sh
BRIDGE="$CHOPSTITCH_WZ/glial-assistance-mcp"
ASSISTANCE_RUN="$(mktemp -d)/runtime"
node "$BRIDGE/node_modules/tsx/dist/cli.mjs" --tsconfig "$BRIDGE/tsconfig.json" \
  "$BRIDGE/src/provision-cli.ts" "$ASSISTANCE_RUN" ws://127.0.0.1:5191

GLADE_HOME="$ASSISTANCE_RUN/home" GLADE_NODE_ASSEMBLED=1 \
  "$CHOPSTITCH_WZ/glade/node/target/debug/glade-node" --profile local \
  --name gyld-viewer-assistance --app "$ASSISTANCE_RUN/assistance.glade" \
  5191 "$ASSISTANCE_RUN/store"
```

Set `CHOPSTITCH_WZ` to the materialized workzone. In a separate shell, start
the live viewer with `GYLD_UI_ASSISTANCE_CONFIG` set to the absolute path of
`$ASSISTANCE_RUN/config.json`. The browser's WebSocket uses the viewer's
origin, so an SSH tunnel needs only the viewer port for browser access.

Choose **Enable inspection** and open **View shared state** for a local
snapshot. To connect an agent, use the existing stdio bridge on the viewer
host with the private config and Glade schema as arguments.

```sh
node "$BRIDGE/node_modules/tsx/dist/cli.mjs" --tsconfig "$BRIDGE/tsconfig.json" \
  "$BRIDGE/src/cli.ts" "$ASSISTANCE_RUN/config.json" "$CHOPSTITCH_WZ/taut/corpus/glade.ir.json"
```

Accept the intended pairing in the browser. **Enable zoom writes** offers a
separate grant for desktop scale only. It accepts values from 70% through
150% and uses a writable reference from a fresh `readState` before each
write. **Stop sharing** ends either grant.

## Verification

`npm test` runs the Gryth plugin boundary, gateway, and Assistance transport tests.
The focused browser suites use real Gryth contexts, Grip Taps and Glial IndexedDB
with fixture catalog responses.

```sh
node tests/clean-read-plugins.browser.mjs /path/to/chrome
node tests/clean-writes.browser.mjs /path/to/chrome
node tests/task-save-recovery.browser.mjs /path/to/chrome
node tests/clean-requirements.browser.mjs /path/to/chrome
```

The live browser
smoke test requires Chrome, the Glade node and supplier binaries, and a Python
environment with Gyldan Native Shared available. It creates its own catalog.

```sh
python3 scripts/test-live-viewer.py --node /path/to/glade-node \
  --supplier /path/to/gyldan-glade-api --chrome /path/to/chrome --local-access
```

Omit `--local-access` to exercise browser-token access. Use `--client` for a
Gyld client checkout outside the workzone.

With an Assistance-enabled dev viewer running, test pairing and revocation
from an isolated browser profile.

```sh
node scripts/test-assistance.mjs http://127.0.0.1:5174 /path/to/chrome \
  "$ASSISTANCE_RUN/config.json" "$CHOPSTITCH_WZ" --write
```

Omit `--write` to test read-only pairing.

See [architecture and repository layout](docs/architecture.md).
