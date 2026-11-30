# Repository layout

The browser app uses the same separation of entry, composition, tools, and
development services as ChopStitch.

| Location | Responsibility |
| --- | --- |
| `src/direct-web.ts`, `src/boot.tsx` | Browser entry and Gryth composition, including appearance and desktop setup |
| `src/direct-catalog.ts`, `src/catalog-connection.ts` | Glade connection, request routing, selection, and watches |
| `src/plugins/` | Handle, concept, folder, session, task, document, activity, and release views |
| `src/debug/` | Paired Assistance controls and the allowlisted GRIP state projection |
| `server/` | Opt-in Assistance development setup |
| `tests/`, `scripts/` | Glade connection tests, dependency setup, and browser smoke tests |

The browser uses one Glade WebSocket with transient channels for Gyld
commands, replies, and watches. Gyldan stores committed records and receipts.
Edits use the last opened record revision. The viewer checks or retries an
uncertain save with its original request ID.

The supplier mounts one project and tracks the active handle and selection
revision for each viewer session and Gryth desktop. Each desktop starts with
the configured handle. The supplier checks the selection revision on every
command. The worker verifies project registration and resolves the native
handle before reading or writing it. The viewer remembers visited selections
and confirms them with the supplier before submitting writes. It keeps up to 64
committed read snapshots in browser IndexedDB, scoped by mount, desktop,
handle, selection revision, and query. Snapshots are eligible to restore for
24 hours and live reads replace them when the connection is available.

Development Assistance uses a separately provisioned Glade node and an
explicit browser grant. Agents receive selected workspace, desktop, tab, and
navigation state. A separate grant provides revision-checked zoom writes.
