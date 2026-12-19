# Server and web code boundaries

This file describes code responsibilities. Product plans and operations notes
live in the local `glsoop-docs` vault.

| Classification | Entry points | Rule |
| --- | --- | --- |
| Current | `server.js`, `routes/`, `services/`, canonical `/start`, `/`, `/explore`, `/write`, `/posts/:id` | Extend these paths first. A dated campaign being inactive does not make the API legacy. |
| Required compatibility | `/html/editor.html`, `/html/post.html`, legacy auth handling, migrations and old DB bootstrap | Preserve API/URL/data contracts until callers and migration needs are verified. |
| Experimental | `public/html/editor2.html`, `editor3.html`, `post3.html` and their JS/CSS | Keep separate from canonical navigation. No deletion based only on file age or reference counts. |
| Compatibility for experiments | `public/editor2.html`, `editor3.html`, `post3.html` | Redirect aliases preserve old URLs, query strings and hashes. |

`routes/postRoutes.js` owns HTTP validation and transaction orchestration.
`services/postWritingEvents.js` owns canonical event/prompt context persistence
and post activation events. `utils/dbAsync.js` uses the existing SQLite connection
so extracting a service does not change transaction ownership.

The campaign key containing `prototype` is a persisted/public identifier. It is
not a reason to rename or delete the current feature. Historical prompt sets
also remain necessary when reading previously published posts.

`utils/recurringWritingPrompts.js` owns the versioned everyday prompt catalogue.
`utils/dailyWritingCampaign.js` selects the KST calendar cycle and retains the
historical catalogue for saved drafts/posts. Growth calendars opt into
`scope=current_cycle`; the unscoped event-post API retains its history contract.
Recurring content does not automatically enable reminder pushes.

Run `npm run check:orphans` as a reference heuristic, not as proof that an
unreferenced URL has no users. Run the writing-event, prompt-quest and real
signup tests when changing these boundaries.

`npm run docs:check` validates planning-note metadata and local links when the
private sibling vault is available. It reads the vault without publishing it.
