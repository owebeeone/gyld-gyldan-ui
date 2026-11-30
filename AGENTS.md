# Gyld on Gyldan UI

Read the workzone's [GWZ rules](../AGENTS_GWZ.md) before working in this
repository.

This repository owns the Gryth composition, the viewer's Glade connection, and
the opt-in development Assistance integration. The Gyld client owns
catalog access and the validation and transaction rules for records. Gryth,
GRIP, Glade, and the ChopStitch workzone dependencies are reference sources.

Use the setup and verification commands in [README.md](README.md). The
browser smoke tests use disposable catalogs and isolated browser profiles.

Follow the Gryth dependency's CodingRules.md and GrythPluginContract.md.
Declare Grips once. Plugin view modules render Grip state and invoke Grip
modifiers. Use Gryth ToolDef.tabTaps and destination parameters. Put state,
mutations and I/O in supplied Tap factories outside view modules.
Persist the viewer's durable state via Glial IndexedDB. The contract tests
run with npm test and the README lists the browser checks.
