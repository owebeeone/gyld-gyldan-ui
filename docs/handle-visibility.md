# Handle layout and record visibility

Target: `main`, alpha. Deliverables are a pane-sized Handle Explorer and visible
handle membership beside record names. The UI owns graph geometry and labels;
the Gyld client owns project-authorized metadata on its existing read calls.
Gryth, GRIP, Glade and the database engine are reference-only dependencies.

Handle Explorer measures both dimensions of its pane. It uses connected-node
springs, repulsion, collision separation and damping, following the Workspace
graph approach. Each pane settles independently when its size or handle list
changes. Cards retain readable sizes; crowded graphs may scroll vertically.
A deterministic nonoverlapping placement is retained if the solver jams.
Handle selection and context-menu actions keep their existing behavior.
Arrowheads identify the parent-to-child direction independently of placement.
Initial placement follows parent order rather than alphabetical order, so a
narrow pane presents the database root, then the mounted project, then its
work handles. Routed branches from different parents use distinct rails and
separate incoming/outgoing ports; they must not merge into a misleading common
trunk. Cards also name their parent explicitly. Visual checks cover the full
two-level tree and every rendered parent/child edge, not only node presence.

Workspace lists, document details, tasks and concept/folder graphs show the
authorized handle views in which each record is visible. Ancestors use the
selected snapshot's captured versions, including copy-on-write forks. They
are checked in batches per page without a separate request per row. Folder
membership is separate from record visibility. A changed marker compares the
record with its nearest visible ancestor.

These labels identify visible handle membership, not the original creator or
physical storage ownership. Record provenance stops at the mounted project;
private project records and upstream record contents are not disclosed.
Missing metadata is not replaced with a guessed handle. Concepts are schema
records and receive the same explicit membership metadata as other names.

`handle.list` also returns native ancestor identities as `mode: ancestor` and
links the mounted project to its parent. The database root is labelled `main`;
intermediate ancestors without a project registration are labelled by UUID.
These handles can be selected and opened from the context menu for ontology
inspection. Their workspace metadata has `schema_only: true` and `read_only:
true`; concept browsing is supported, project-data lists are empty and
project-data writes are forbidden. Their unrelated descendants are not exposed.
The host supplies the database for native ancestry discovery; a root mount
has no extra ancestor rows.

Concept provenance includes schema ancestors above the project mount. It shows
the effective definition's source separately from the handles where it is
visible. Comparing definitions includes inherited descriptors and property
metadata such as validators, while ignoring capture-version identifiers. This
detects an overridden property even if the concept's own record did not change.
Captured COW ancestor versions are retained. Project-record provenance keeps
its existing project boundary.

Visible provenance is concise: `From main` for an inherited concept definition,
or `From <handle>` for other inherited records. Local definitions and local
record values omit the label. Detailed captured-view visibility remains in the
tooltip; it is not repeated beside every name. For project records without a
definition source, the label identifies the nearest visible inherited handle,
not the historical creator.

Verification: `npm test`, `npm run build` and
`node scripts/test-folder-results.mjs` cover graph geometry, real pane resizing,
record labels and existing folder navigation. Client tests cover captured
ancestors, document overrides, schema visibility and private-project exclusion.
