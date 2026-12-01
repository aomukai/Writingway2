**Writingway2 maintenance update**

- **Safer saves.** When you switch scenes, Writingway saves your latest edits first. If a save fails, the status tells you. Editing scene prose also flags its summary as outdated.
- **Safer backups.** A restore that fails partway keeps your current project intact. Deleting a project clears it from your library and keeps your saved exports and backup versions.
- **More control over AI drafts.** You can stop a draft while it streams. Switching scenes stops it, too. If a retry fails, your earlier draft stays in place. Retry and Discard protect your own edits.
- **Cleaner AI output.** Writingway keeps model reasoning out of drafts and rewrites, and tells you when a model returns no prose.
- **References keep their names.** This release includes the earlier fix that keeps names and scene titles in your beats. For example, “Let @[Foo] attack @[Bar]” reaches the model as “Let Foo attack Bar.” [Earlier fix](https://github.com/aomukai/Writingway2/commit/71139a50f4876a1b75dbab7dc52b44d9668554ff) · [Issue #24](https://github.com/aomukai/Writingway2/issues/24)
- **Local startup and updates.** Writingway loads its core tools without a CDN. The updater leaves your project files, backups, and models alone and can restore the previous app files if installation is interrupted.

**Windows** · If you're upgrading from the previous version, use the new `start.bat` once to enable the new updater. If you install into a new folder, bring over your local projects, backups, and models. Keep using the same browser profile and Writingway address.
