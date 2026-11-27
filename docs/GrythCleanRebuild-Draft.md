# Gyld viewer Gryth rebuild

Status **acceptance review pending**.

The operator requested a clean rebuild and independent review of every Gyld
viewer plugin. The superseded implementation and tests serve as behavior
references. The startup chain registers thirteen tools under eleven static
plugin Grips. Each tool uses Gryth ToolDef. Plugin view modules render Grip state,
send Grip intents, and handle DOM events. Tab state, permissions, command
construction, catalog I/O and persistence belong in the Tap modules. The
tool link fields belong to Gryth's live tab context. The viewer uses the
provided Grip and Glial Taps and the Glade gateway.

## Existing Gryth pattern

Gryth's Code Explorer and File Viewer declare the WTA Grip once. Each tab
is seeded by ToolDef.tabTaps with createAtomValueTap. An inherited tabLinkField
lets a wired file viewer read the Explorer's selection through the shell's
parent context. Gyld Browser and Record Detail use this same context chain.
The record provider reads the Grip as a destination parameter. The desktop
holds the context across presentation unmounts and updates link fields when
a record is retargeted.

## Composition and gates

| Plugin | Context, supplied Taps, and behaviors to challenge | Fresh browser evidence |
| --- | --- | --- |
| Handles | Static Handles registration, per-tab form with Glial, shared handle census, scoped selection and child creation | Write suite opens Handles and reads the real tab context. Child command is checked via Handle Explorer's shared feature Tap. |
| Handle Explorer | Own plugin Grip, same read scope, graph navigation and write confirmation | Write suite renders the handle hierarchy, opens child form and asserts the supplier command. |
| Concepts | Standard live stream Tap, destination key and native snapshots, deltas and provenance, separate shared reconnect, private graph state and zoom | Read suite verifies shared reader, fallback, retarget, cleanup, move and IndexedDB reload. |
| Folders | Live destination from link, paged collection, private form and intent, create and file/remove with valid receipt | Write suite opens Folders and checks a write. Remaining drag and removal evidence is recorded separately when available. |
| Folder Explorer | Full outline, scoped folder opening and type count action; host placement implemented behind Grip intents | Write suite opens Folder Explorer and follows a folder/type count. |
| Folder Results | Same source folder pages, separate type projection, navigation and result reuse | Write suite observes only the requested type from a mixed folder. |
| Sessions | Shared scoped live read, per-tab page demand in Glial, highlight from link, open linked task | Read suite verifies pagination reload and per-handle isolation, retarget and exact task link. |
| Task List | Title order, server-side obsolete exclusion, scoped result sharing, private filter and page demand | Focused Chrome covers list context across row and New actions, reuse, independent scopes and reload. |
| Task Viewer/Editor | Record destination link, private Glial drafts, status and history, direct editor Grip lookups, durable receipt reconciliation | Write and recovery suites cover move, reload, cancellation without a command, status eligibility and exact recovery. |
| Document List | Scoped document reads, independent page demand and links to record panes | Focused Chrome covers open, reuse and new-record behavior. |
| Document Viewer/Editor | Record destination, direct editor Grip lookups, section diagrams, linked-requirement revision checks and atomic batch saves | Focused Chrome covers move/reload and linked requirements. Supplier tests cover the atomic commit, conflicts, recovery and reopen. |
| Activity | Live outputs and link intents, independent tab page demand | Read suite verifies exact links and two live tabs sharing one catalog read. |
| Release checklist | Live list and per-tab page demand | Read suite verifies the checklist from its own registered context. |
| Connection, recovery and opt-in Assistance | Root presentation and intents, private local writer, durable journal before writes, Glade gateway, dev-only inspection | Both suites exercise shared root behavior. Unit tests cover the gateway and Assistance transport. A read-only Windows smoke uses the disposable Alpha 5 catalog. |

The focused Chrome suites assemble the actual Gryth Desktop and context
graph with Grip factories and Glial IndexedDB. Catalog test fixtures supply
deterministic responses and simulate a lost reply after commit. The live
Windows read smoke uses the local-worker preview. A native Glade-node
end-to-end run is a separate integration witness and requires the node and
supplier binaries. Existing upstream Settings is rendered by Gryth.

Run `npm test`, `npm run build`, and the browser scripts documented
in the README. Verify against one settled viewer tree. Inspect the actual
view-to-Tap-to-supplier and Glial recovery paths, including each tool above.

## Open Gryth lifecycle counterexample

Run the write suite with `--same-turn-tab-reuse`. Closing the highest
numeric tab ID and reopening Tasks before the queued desk observer sees
the closed record currently reuses the existing MatchingContext. The new
pane can then show the previous draft. In the ordinary path, where Gryth
observes the close between the two actions, a later tab reusing that numeric
ID gets a fresh Glial slot and the old command remains in the root journal.

The supplier in this scenario is a fixture, but the tab allocation and
reaper are the dependency's production code. The requested scope makes
Gryth reference-only. A change to the shell's identity or retirement
semantics needs a decision at that boundary before introducing any viewer
machinery that substitutes for it. The operator deferred this work to Gryth #3.
