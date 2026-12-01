// Filesystem-backed project save module.
(function () {
    const SAVE_ENDPOINT = '/api/save-project';
    const SUCCESS_MESSAGE_DURATION_MS = 2500;

    function clearFilesystemSaveMessage(app) {
        if (!app) return;
        if (app.filesystemSaveTimeout) {
            clearTimeout(app.filesystemSaveTimeout);
            app.filesystemSaveTimeout = null;
        }
    }

    function setFilesystemSaveMessage(app, message, tone = 'success', durationMs = 0) {
        if (!app) return;
        clearFilesystemSaveMessage(app);
        app.filesystemSaveTone = tone;
        app.filesystemSaveStatus = message;

        if (durationMs > 0) {
            app.filesystemSaveTimeout = setTimeout(() => {
                app.filesystemSaveStatus = '';
                app.filesystemSaveTimeout = null;
            }, durationMs);
        }
    }

    async function buildProjectSnapshot(app) {
        if (!app?.currentProject) throw new Error('No project selected');
        return window.ProjectData.snapshot(app.currentProject.id);
    }

    async function saveCurrentProject(app) {
        if (!app || !app.currentProject) {
            return { ok: false, error: 'No project selected' };
        }

        if (app.filesystemSaving) return { ok: false, error: 'Disk save already in progress' };
        const projectId = app.currentProject.id;
        app.filesystemSaving = true;
        setFilesystemSaveMessage(app, 'Saving to disk...', 'info');

        try {
            const canEdit = !window.TabSync || window.TabSync.isPrimaryTab();
            if (canEdit && app.currentScene) {
                const saved = await window.Save.saveScene(app);
                if (!saved) {
                    throw new Error(app.saveStatus || 'Scene save failed');
                }
            }

            const snapshot = await window.ProjectData.snapshot(projectId);
            const response = await fetch(SAVE_ENDPOINT, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(snapshot)
            });

            const result = await response.json().catch(() => ({}));
            if (!response.ok || !result.ok) {
                throw new Error(result.error || `HTTP ${response.status}`);
            }

            app.lastFilesystemSavePath = result.path || '';
            setFilesystemSaveMessage(
                app,
                result.path ? `Saved to ${result.path}` : 'Saved to disk',
                'success',
                SUCCESS_MESSAGE_DURATION_MS
            );
            return result;
        } catch (e) {
            console.error('Filesystem save failed:', e);
            setFilesystemSaveMessage(app, `Disk save failed: ${e.message || e}`, 'error');
            return { ok: false, error: e.message || String(e) };
        } finally {
            app.filesystemSaving = false;
        }
    }

    window.FileSystemSave = {
        buildProjectSnapshot,
        saveCurrentProject
    };
})();
