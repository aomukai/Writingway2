# Writingway2 maintenance changelog

## Manuscript and backups

- Scene saves serialize within a tab and commit the text, word count, POV settings, and scene metadata in one IndexedDB transaction. A failed write rolls back the entire save. Scene and project navigation flush pending edits. Conflict checks compare the loaded and stored revisions within the transaction.
- Any saved prose change marks the existing scene summary stale, including manual saves and generated changes. Summarizing a scene reads that scene's text. A summary generated from an older version stays marked stale.
- Disk saves and backups read a consistent database snapshot. A failed read aborts the snapshot. The server syncs and replaces the completed file before removing an older filename from a renamed project.
- Restore validates the selected project, the backup structure, and scene content IDs. A single transaction replaces the records and removes content from scenes absent in the restored version. Record collisions abort the restore. Older backups may omit optional collections, in which case their current records are retained.
- Deleting a project removes its browser records, including scene text, Codex, prompt history, and Workshop sessions. Disk exports and backup versions remain recovery copies.
- New GitHub Gist backups are assigned to their projects. Restores verify the project ID in the backup and constrain authenticated requests to GitHub's Gist API.

## Generation and references

- The shared generation transport reads final text from streamed or complete responses. It filters structured reasoning and inline `<think>` blocks, handles split UTF-8 and final events, and reports empty and error responses.
- Beat generation previews text while it streams. Stop and scene switches cancel the request. A complete response is committed only if its originating scene and source text still match. Retry replaces the previous draft after a successful response. Discard protects changed passages and keeps separately appended text.
- Rewrites bind to their original scene and selection. Closing a rewrite cancels the request.
- Prompt preview and generation share the reference resolver. References are project-scoped and deduplicated by ID. Full-scene context takes precedence when a mention points to the same scene. Plain title mentions resolve when the project has a unique match.
- The previously published [mention-preservation fix](https://github.com/aomukai/Writingway2/commit/71139a50f4876a1b75dbab7dc52b44d9668554ff) keeps `@[Title]` and `#[Title]` visible to the model as ordinary prose. Its regression cases remain part of the suite. [Issue #24](https://github.com/aomukai/Writingway2/issues/24)
- Removed the unused simulated generation module and the non-transactional scene save fallback.

## Local app and updates

- The loopback app server serves approved UI assets and checks the request host and origin. Filesystem endpoints validate IDs, reject linked paths, and restrict mutation to same-origin JSON requests. Private directories are outside the static asset list.
- Markdown rendering permits the supported formatting elements and link protocols. It strips event handlers and Alpine directives from rendered text.
- Dexie and JSZip are bundled at the versions previously loaded from CDNs. Alpine was updated from 3.12.0 to 3.17.5 after the project-deletion browser test reproduced an editor teardown error. New API keys and GitHub tokens are persisted only when the author elects to remember them. Existing saved credentials retain that setting. Gemini sends its key in a request header. Generation no longer logs prompts or model responses.
- The updater downloads the commit shown in the app and validates the archive before staging. Both launchers use the same application and rollback code. The updater limits writes to app paths and keeps a recovery journal. Projects, backups, models, and local configuration are outside that scope. The legacy updater entry point exits without starting a second server.
- Source archives exclude historic project files, backup folders, runtime logs, and development dependencies. Those historic files were retained in the Git tree to avoid removing a local file during an ordinary Git update.

## Verification and compatibility

- The regression suite exercises Chromium against the app server, along with provider-response fixtures and temporary-directory server tests. CI runs on Ubuntu 24.04 and Windows. The Ubuntu runner matches the pinned Playwright version.
- Author edits to a generated passage are treated as authoritative. Retry and Discard require a matching generated range because a changed passage cannot be identified safely by its previous character offsets.
- The embedded Workshop mention dropdown remains a separate item in issue #24. This pass covers prompt reference resolution and prose/rewrite reasoning. Provider tests use fixtures for the response formats and require no credentials.
- The previous Windows launcher excluded itself from file replacement. Windows users should install this update with the new `start.bat` once to get rollback on future updates. Use the same browser profile and `http://localhost:8000` address, and move existing `projects/`, `project-backups/`, `models/`, and `llama/` folders if installing into a new directory.
