# Folder results

Target: `main`, alpha. The UI owns the result plugin, explicit type actions and
split/tab placement. The Gyld client supplies the existing folder-member page
API; its artifact projection additionally returns the concept name already
used by folder counts. Gryth, GRIP, Glade and database storage are reference-only.

Clicking a folder's title or background retains the existing Folders behavior.
Each type count is a separate keyboard-accessible button opening Folder Results
for that folder, type and mounted handle. Clicking a type does not bubble into
the folder action. Results do not follow subsequent folder selections.

Results consume all pages of the visible direct-member listing and apply the
same kind/concept labels as the counts. Empty states are shown only after all
pages have been checked; repeated cursors and request errors are reported.
The current desktop and mount remain part of view identity. Existing matching
results are revealed rather than duplicated.

When the explorer is fully visible, tall enough for two usable panes, and its
current content fits the upper half, open results below it. Do not subdivide an
already vertically split explorer. Otherwise add a tab, reusing this explorer's
existing result frame when available. Small or occluded panes use tabs.
Placement uses the desktop's existing exported window/layout operations.
No dependency API or infrastructure change is required.

Verification covers kind/subtype filtering, later-page matches, cancellation,
duplicate/repeated pagination, and tall/small/occupied/split placement. The
existing live smoke fixture continues to inspect type counts alongside folder
navigation, drag/drop and context-menu actions.

Run `npm test`, `npm run build`, and `node scripts/test-folder-results.mjs`.
The last command uses a disposable browser profile and read-only fixture
responses to exercise the real plugins and desktop layout. Pass a Chrome
executable path as its first argument when using a non-default installation.
