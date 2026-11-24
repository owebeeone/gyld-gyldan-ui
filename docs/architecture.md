# Repository layout

The browser app uses the same separation of entry, composition, tools, and
development services as ChopStitch.

| Location | Responsibility |
| --- | --- |
| `src/main.tsx`, `src/boot.tsx` | Browser entry and Gryth composition, including appearance and desktop setup |
| `src/plugins/` | Handle, concept, folder, session, task, document, activity, and release views |
| `src/debug/` | Paired Assistance controls and the allowlisted GRIP state projection |
| `server/` | Local viewer gateway and opt-in Assistance development transport |
| `tests/`, `scripts/` | Gateway and transport tests, dependency setup, and browser smoke tests |

The viewer gateway carries correlated Gyld commands and replies over one
transient Glade channel. Gyldan stores committed records and receipts. Edits
use the last opened record revision, and uncertain saves can be checked or
retried with the original request ID.

The supplier mounts one project and its configured handle. The local gateway
serves one shared viewer session and keeps one active handle and selection
revision per Gryth desktop ID. Each desktop starts with the configured handle.
The gateway validates changes on the existing Glade channel. Commands carry
the desktop's selection revision and target handle. The gateway rejects stale
commands before forwarding, and the supplier verifies project registration
and resolves the native handle before reading or writing it. This session
state lives in memory for the lifetime of the gateway. The viewer remembers
visited selections in memory, verifies them on return, and confirms a warmed
selection with the gateway before submitting a write. It keeps up to 64
committed read snapshots in browser IndexedDB, scoped by mount, desktop,
handle, selection revision, and query. Snapshots are eligible to restore for
24 hours and live reads replace them when the connection is available.

Development Assistance uses a separately provisioned Glade node and an
explicit browser grant. Agents receive selected workspace, desktop, tab, and
navigation state. A separate grant provides revision-checked zoom writes.
