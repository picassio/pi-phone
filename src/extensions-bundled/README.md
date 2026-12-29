# Drop-ins that come with pi-phone

Drop-in extensions shipped in the app (PP-706): each `<name>.ts` here, with its browser part (`<name>.js` or `<name>/`),
is a drop-in in every way, written against the drop-in API alone (`src/extension-builder/skills/extension-builder/
references/`) and loaded and checked as the owner's drop-ins are (`src/server/reload.ts`, source `bundled`). They differ
in three things: they are in the app's own folder, so an update of the app updates them; Settings › Extensions lists
them as "comes with pi-phone" and has no Remove for them; and an owner's drop-in with one of their names is never loaded.
Each stays off until the owner turns it on.

The first is the Grid (PP-701).
