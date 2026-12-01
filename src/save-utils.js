// Serialize saves and commit scene metadata and manuscript text together.
(function () {
    const pending = new WeakMap();

    async function saveScene(app, options = {}) {
        if (window.TabSync && !window.TabSync.isPrimaryTab()) {
            app.saveStatus = 'Read-only tab';
            return false;
        }

        const key = app.instanceKey || app;
        const scene = app.currentScene;
        if (!scene) return false;
        clearTimeout(app.saveTimeout);
        app.saveTimeout = null;

        const text = scene.content || '';
        const settings = {
            povCharacter: app.povCharacter ?? scene.povCharacter ?? '',
            pov: app.pov || scene.pov || '3rd person limited',
            tense: app.tense || scene.tense || 'past'
        };
        const mentions = Object.values(app.beatCompendiumMap || {});
        const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;

        app.isSaving = true;
        app.saveStatus = 'Saving...';
        const task = (pending.get(key) || Promise.resolve()).then(async () => {
            try {
                async function commit(overwrite) {
                    return db.transaction('rw', db.scenes, db.content, async () => {
                        const previous = await db.scenes.get(scene.id);
                        const content = await db.content.get(scene.id);
                        if (!previous) throw new Error('Scene no longer exists');
                        const conflict =
                            (scene.loadedUpdatedAt != null && previous.updatedAt > scene.loadedUpdatedAt) ||
                            (scene.contentLoadedUpdatedAt != null && content?.updatedAt > scene.contentLoadedUpdatedAt);
                        if (conflict && !overwrite) return null;

                        const updatedAt = Math.max(Date.now(), (previous.updatedAt || 0) + 1, (content?.updatedAt || 0) + 1);
                        const modified = new Date();
                        const patch = { ...settings, modified, updatedAt, wordCount };
                        if (mentions.length) patch.mentionedEntries = mentions;
                        if (previous.summary && (content?.text || '') !== text) patch.summaryStale = true;
                        await db.content.put({ ...content, sceneId: scene.id, text, wordCount, modified, updatedAt });
                        await db.scenes.update(scene.id, patch);
                        return { ...previous, ...patch };
                    });
                }

                let saved = await commit(false);
                if (!saved) {
                    if (options.autosave || !confirm('This scene changed in another tab. Overwrite it with your edits?')) {
                        if (app.currentScene === scene) app.saveStatus = 'Save conflict';
                        return false;
                    }
                    saved = await commit(true);
                }

                const fields = {
                    wordCount, summaryStale: saved.summaryStale,
                    loadedUpdatedAt: saved.updatedAt, contentLoadedUpdatedAt: saved.updatedAt
                };
                Object.assign(scene, fields);
                const chapter = app.chapters?.find(item => item.id === saved.chapterId);
                for (const list of [app.scenes, chapter?.scenes]) {
                    const item = list?.find(entry => entry.id === scene.id);
                    if (item) Object.assign(item, saved);
                }

                if (app.currentScene === scene && pending.get(key) === task) {
                    app.saveStatus = scene.content === text && Object.keys(settings).every(key =>
                        app[key] == null || app[key] === settings[key]) ? 'Saved' : 'Unsaved';
                }
                try {
                    window.TabSync?.broadcast(window.TabSync.MSG_TYPES.SCENE_SAVED, {
                        id: scene.id, projectId: saved.projectId, chapterId: saved.chapterId, updatedAt: saved.updatedAt
                    });
                } catch (error) {
                    console.warn('Could not notify other tabs of scene save:', error);
                }
                return true;
            } catch (error) {
                console.error('Scene save failed:', error);
                if (app.currentScene === scene) app.saveStatus = 'Save failed';
                return false;
            }
        });
        pending.set(key, task);
        try {
            return await task;
        } finally {
            if (pending.get(key) === task) {
                pending.delete(key);
                app.isSaving = false;
            }
        }
    }

    async function flush(app) {
        if (!app.currentScene) return true;
        await pending.get(app.instanceKey || app);
        if (app.saveTimeout || ['Unsaved', 'Save failed', 'Save conflict'].includes(app.saveStatus)) {
            if (window.TabSync && !window.TabSync.isPrimaryTab()) return true;
            return saveScene(app);
        }
        return true;
    }

    window.Save = { saveScene, flush };
})();
