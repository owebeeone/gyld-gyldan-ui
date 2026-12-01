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
```

For an existing ChopStitch dependency link, `npm run postsetup` installs the
viewer’s pinned Graphviz package.

## Connect a live project

Start the Glade node and supplier using the
[Gyld client setup](../gyld-gyldan-db/glade-api/README.md). Configure a
viewer key on the supplier. Set `GYLD_DIRECT_GLADE_WORKSPACE` to the
`glade-wz` checkout with browser channel support and `GYLD_DIRECT_NODE`
to the node's loopback WebSocket address.

```powershell
$env:GYLD_DIRECT_GLADE_WORKSPACE = 'E:/path/to/glade-wz'
$env:GYLD_DIRECT_NODE = 'ws://127.0.0.1:5179/'
npm run dev -- --port 5174
```

Open the address printed by Vite and select the viewer key file. Keep the
key outside the served files. The packaged viewer authorizes a browser
automatically at its loopback address. The browser uses Glade for all
catalog operations and HTTP for the site assets.

Run `npm run build -- --outDir /path/to/web` to build static assets.
The packaged launcher supplies the Glade address when it serves the page.
A standalone static host can set `GYLD_DIRECT_NODE` at build time or let
the user enter the loopback address on the connection form.

Open **Settings** from the Gryth launcher for theme, desktop scale, and
font scale.

**Open live Tasks** and **Open live Documents** list project records from the
current desktop's active handle. Choose a record by title or UUID to open its
viewer and editor in a separate pane. Reopening a record on the same handle
reveals the existing pane. The list retains its filters and paging. Use
**New live task** or **New live document** to open a new editor. The record
pane shows the committed revision and offers editing where the supplier permits it.
In **Edit task**, the effective Gyldan concept supplies the available fields.
**Follows up** picks tasks and **Evidence** picks task history entries. Add,
remove, or reorder entries before choosing **Save task**.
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
the Glade connection. Activity shows published work item outputs. Release
checks reflect the project's requirements and recorded verifications.

Choose **Inspect session** from **Sessions** to see the last context the agent
acknowledged, the delivery awaiting confirmation, the current lens changes
pending delivery, and submissions and commands from the agent. Expand a changed
record to see its before and after values. Delivery acknowledgements apply to
the whole context. The inspector refreshes with the workspace watch and also
has a manual refresh control.

**Concepts** loads the schema visible on the active handle and lists each
concept's direct parents. Choose **Graph view** to inspect inheritance and
typed reference relationships. Selecting a concept brings its direct neighbors
together and shows its parents, subtypes, and reference fields in both directions.
The panel renders the graph when its snapshot arrives and tracks committed
schema updates and provenance through the Glade Concepts watch. The
workspace watch refreshes the catalog panes on the current handle when its
data changes. Panes can load as soon as the catalog connects.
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

Accept the intended pairing in the browser. **Enable read/write inspection**
offers a grant to change desktop scale and open concept record lists. Scale
writes use a writable reference from a fresh `readState` and accept values
from 70% through 150%. To open a record list, focus the Concepts pane and
invoke `browseConceptRecords` with the concept's exact displayed label and
the sequence and revision from a fresh `readState`. **Stop sharing** ends
either grant.

## Generated views

**Views** opens the metadata-driven launcher. It includes the work-item
list and history and requirements documents with editable linked rows.

Generated History uses a registered query. Like the other generated
collections, it refreshes from the workspace watch. The separate Tasks pane
uses its dedicated history stream. The Features record view lists linked
Requirements. Generated detail views also show incoming single references
defined by the active handle's schema.

Choose **Browse concepts**, then **Browse records** beside a concept. The
generated list and record views use the schema of that desktop's selected
handle. Concepts added by an overlay appear when that overlay is selected.
Record browsing respects the project's record scope. On a writable
connection, tasks and documents open their own editors. Other project
records whose concept the supplier's write policy covers, such as Features,
Requirements, and Issues, get a generated editor for their text fields and
single references, such as a Requirement's Feature. **Choose** searches the
visible targets. A field with a choice validator in the effective schema
uses a select. The
supplier's Python `Form` definitions set field order and single-line fields.
Concurrent saves update untouched fields, and only a field changed to
different values by both editors asks to keep the draft or use the latest.
Generated panels follow the selected handle on their desktop.

The Concepts viewer shows how many records of each concept are visible on
the selected handle, and the count in each inherited handle when there is
more than one. The counts refresh shortly after each commit. In graph
view, the overview lays out inheritance as a tree and draws a concept's
references when you point at it. Focusing a concept places the concepts
that refer to it on the left, the concepts it refers to on the right, its
parents above, and its subtypes below. The table under the graph lists each
relationship with its field, record count, and **Browse records**.

## Verification

The generated-view integration check uses a disposable catalog with an
overlay-only field and opens the real viewer in Chrome. Build the frontend
and supplier, then run `gyldan-viewer/tools/test_generated_views.py` from
the workzone with `--web`, `--node`, `--supplier`, and `--chrome`.

`npm run check` checks TypeScript. `npm test` covers the Gryth plugin
boundary and the Glade and Assistance connection paths.
The focused browser suites use real Gryth contexts, Grip Taps and Glial IndexedDB
with fixture catalog responses.

```sh
node tests/clean-read-plugins.browser.mjs /path/to/chrome
node tests/clean-writes.browser.mjs /path/to/chrome
node tests/task-save-recovery.browser.mjs /path/to/chrome
node tests/clean-requirements.browser.mjs /path/to/chrome
```

For a live smoke, launch the packaged viewer against a disposable catalog.
The Chrome test checks that catalog requests use its Glade WebSocket and
that HTTP requests serve only the website.

```sh
node scripts/test-direct-website.mjs http://127.0.0.1:5181/ \
  ws://127.0.0.1:5179/ --automatic /path/to/chrome
```

For a standalone build, replace `--automatic` with the path to its viewer key.

With an Assistance-enabled dev viewer running, test pairing and revocation
from an isolated browser profile.

```sh
node scripts/test-assistance.mjs http://127.0.0.1:5174 /path/to/chrome \
  "$ASSISTANCE_RUN/config.json" "$CHOPSTITCH_WZ" --write
```

Omit `--write` to test read-only pairing. With `--write`, the smoke check
also exercises approved record navigation and zoom changes.

See [architecture and repository layout](docs/architecture.md).
