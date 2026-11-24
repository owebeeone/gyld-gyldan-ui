# Requirements document editing

Target: `main`, alpha. The approved behavior is one Edit document mode making
the document fields and all linked requirements editable. Saving an individual
requirement sends its changes together with the current document fields in
one request and one database transaction. Other requirement drafts stay in the
form. Save document commits only document fields. Done editing exits; Discard
remaining edits discards drafts while retaining earlier acknowledged saves.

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

The UI owns the form, drafts, pagination, revision refresh and save recovery.
The Gyld client owns linked-record authorization and the atomic update. Gryth,
GRIP, Glade and database storage remain reference-only. This change edits
existing requirement statements, acceptance criteria and priority; status is
shown. Creation retains its existing form. Adding, removing, reordering and
bulk updates are separate follow-up work.

The editor loads a fresh document and every requirement page before enabling
edits. Reads return complete text and each requirement's revision, plus the
document revision. Each page is checked against that document revision; a
repeated cursor, changed membership or missing revision refuses the load.
Requirements remain separate records, keyed by UUID. Omitted requirements are
never deleted or replaced, and their source, status and verification links
remain intact.

`document.update` accepts one optional `requirement_update` containing the
requirement UUID, expected revision, statement, acceptance criteria and priority.
The worker checks the document revision, actual linked membership, project
ownership and requirement revision inside the existing transaction. It updates
both records and the idempotency receipt in that transaction. A conflict or
invalid link publishes neither update. An empty priority clears that value.
Writes stay in the selected handle; inherited parent records are unchanged.

After an acknowledged save, the editor loads fresh revisions and checks that
the values still match its request. It refreshes the saved requirement and
document while preserving other drafts and their original conflict tokens.
If another edit has already replaced those values, explicit reload replaces
only the document and selected requirement. Uncertain outcomes freeze the form
and retain the exact request and UUID for status checks or retries. A confirmed
save followed by a failed read permits read recovery, not another write.

Verification includes full text beyond summary lengths, pagination, one-commit
updates, stable identities, retry receipts, conflict rollback, linked membership,
read-only refusal, child-handle isolation and draft retention. Run `npm test`,
`npm run build`, and `node scripts/test-requirements-edit.mjs` in the UI. The
browser test uses an isolated fixture, profile and catalog-free command stub.
Client coverage is in `test_glade_document_writes` and the scoped requirements
pagination test in `test_glade_api` using the Native Shared provider.
