# Drop-In Claude Artifact Hosting (`agent/artifact/`)

Already have an interactive **Claude Artifact** (HTML or React `.jsx`/`.tsx`) that you want running live in the cloud with daily refreshed data, 90-day SQLite history, and Google Sign-In?

Drop ONE file into this folder (or paste it in `npm run setup` / `/launch`):
- `agent/artifact/index.html` — any standalone HTML/JS/CSS Artifact
- `agent/artifact/artifact.jsx` (or `artifact.tsx`) — any single-file React Artifact exported from Claude

When present, LiftOff automatically serves your Artifact at `/` (while keeping `/items`, `/memory`, and `/?native=1` available) and injects:

- `window.__LIFTOFF_DATA__` — `{ agentName, viewer, run, runs, items, annotations, pipelineStatus }`
- `window.liftoff.saveNote({ targetId, note, priority, actionRequired, owner })` — saves persistent team notes/overrides into SQLite so tomorrow's AI run learns from them!
- `window.liftoff.triggerRun()` — queues an immediate cloud run
- `window.liftoff.switchRun(runId)` — switches to any historical SQLite run snapshot
