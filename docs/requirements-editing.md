# Requirements document editing

Target `main` for alpha. Open a Requirements document from the list to edit
its fields and all linked requirements in the same record pane. Save submits
all changed linked requirements and the document fields under one request ID.
The list retains its position and the record pane retains its drafts when it
moves or reloads.

Priority choices come from the effective Requirement concept's priority
property validator, returned with document/workspace metadata. A finite text
membership rule produces a dropdown; other rules retain a text control checked
by the validator. The current ontology offers `must-have`, `should-have` and
`could-have`, displayed with readable labels. Unspecified clears an optional
property. The client validates against that same effective definition inside
the transaction, and native validation independently enforces it. The gateway
checks the request shape rather than duplicating a concept's choices.
Invalid stored values remain visible and
flagged until explicitly corrected; they are not silently normalized. Save
errors appear beside the affected requirement, including invalid priorities.

Each requirement shows its own handle provenance in both reading and editing
views. Membership is checked against project-visible requirement records in
the selected handle's captured ancestor versions, independently of document
placement. A changed marker compares that requirement with its nearest visible
ancestor. These labels stop at the mounted project, as other record labels do.

The viewer Taps own drafts, pagination, revision refresh and save recovery.
The editor resolves state and modifiers through its record pane's Grips.
The Gyld client owns linked-record authorization and the atomic update. Gryth,
GRIP, Glade and database storage remain reference-only. This change edits
existing requirement statements, acceptance criteria and priority; status is
shown. Creation retains its existing form. Adding, removing and reordering
the links are separate follow-up work.

The editor loads a fresh document and every requirement page before enabling
edits. Reads return complete text and each requirement's revision, plus the
document revision. Each page is checked against that document revision; a
repeated cursor, changed membership or missing revision refuses the load.
Requirements remain separate records, keyed by UUID. Omitted requirements are
never deleted or replaced, and their source, status and verification links
remain intact.

`document.update` accepts an optional nonempty `requirement_updates` array.
Each distinct linked UUID carries its own expected revision, statement,
acceptance criteria and priority. The worker checks the document revision and
validates the membership, project, revision and priority for every row in
one transaction. The transaction publishes the document, linked changes and
receipts together. `records.requirements` lists the updated UUIDs in request
order. A conflict or invalid link aborts the whole transaction. An empty
priority clears that value. Writes stay in the record pane's target handle.
Existing clients can still use `requirement_update` to update a single row.

After an acknowledged save, the editor loads fresh revisions and checks that
the submitted values still match. Uncertain outcomes freeze the form and
retain the exact command and request ID for status checks or retries. If the
fresh read fails after confirmation, retry reading to reconcile the editor.

Verification includes full text beyond summary lengths, pagination, one-commit
updates, stable identities, retry receipts, conflict rollback, linked membership,
read-only refusal, child-handle isolation and draft retention. Run `npm test`,
`npm run build`, and `node tests/clean-requirements.browser.mjs <chrome>` in the UI. The
browser test uses an isolated fixture, profile and catalog-free command stub.
Client coverage is in `test_glade_document_writes` and the scoped requirements
pagination test in `test_glade_api` using the Native Shared provider.
