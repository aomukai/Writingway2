// Backup module
// Supports GitHub Gist backups today and local filesystem versioning via the app server.

(function () {
    const BACKUP_INTERVAL = 5 * 60 * 1000;
    const LOCAL_BACKUP_CREATE_ENDPOINT = '/api/create-backup';
    const LOCAL_BACKUP_LIST_ENDPOINT = '/api/list-backups';
    const LOCAL_BACKUP_GET_ENDPOINT = '/api/get-backup';
    let backupIntervalId = null;
    const gistKey = projectId => `writingway:backupGist:${projectId}`;
    const backupFilename = 'writingway-backup.json';

    function providerLabel(provider) {
        switch (provider) {
            case 'github': return 'GitHub Gist';
            case 'local': return 'Local Versioning';
            case 'onedrive': return 'OneDrive';
            case 'gdrive': return 'Google Drive';
            default: return 'Backup';
        }
    }

    function providerAvailable(provider) {
        return provider === 'github' || provider === 'local';
    }

    const BackupManager = {
        providerLabel,

        providerAvailable,

        isProviderConfigured(app) {
            switch (app.backupProvider) {
                case 'github':
                    return !!app.githubToken;
                case 'local':
                    return true;
                default:
                    return false;
            }
        },

        canBackup(app) {
            return !!app.currentProject && this.isProviderConfigured(app) && this.providerAvailable(app.backupProvider);
        },

        canRestore(app) {
            if (!app.currentProject || !this.providerAvailable(app.backupProvider)) return false;
            if (app.backupProvider === 'github') return !!app.githubToken && !!app.currentProjectGistId;
            if (app.backupProvider === 'local') return true;
            return false;
        },

        isAutoBackupReady(app) {
            return !!app.backupEnabled && this.canBackup(app);
        },

        async validateGitHubToken(token) {
            try {
                const response = await fetch('https://api.github.com/user', {
                    headers: {
                        'Authorization': `token ${token}`,
                        'Accept': 'application/vnd.github.v3+json'
                    }
                });
                if (response.ok) {
                    const user = await response.json();
                    return { valid: true, username: user.login };
                }
                return { valid: false, error: 'Invalid token' };
            } catch (e) {
                return { valid: false, error: e.message };
            }
        },

        async exportProjectData(app) {
            if (!app.currentProject) return null;
            return window.ProjectData.snapshot(app.currentProject.id);
        },

        selectProject(app, projectId) {
            app.currentProjectGistId = localStorage.getItem(gistKey(projectId)) || app.legacyBackupGistId || '';
            app.showRestoreModal = false;
            app.backupList = [];
        },

        async backupNow(app) {
            if (window.TabSync && !window.TabSync.isPrimaryTab()) {
                return { success: false, error: 'This tab is read-only' };
            }
            switch (app.backupProvider) {
                case 'github':
                    return await this.backupToGist(app);
                case 'local':
                    return await this.backupToLocalVersioning(app);
                case 'onedrive':
                case 'gdrive':
                    return { success: false, error: `${providerLabel(app.backupProvider)} backup is not implemented yet.` };
                default:
                    return { success: false, error: 'Unknown backup provider' };
            }
        },

        async listBackups(app) {
            switch (app.backupProvider) {
                case 'github':
                    return await this.listGitHubBackups(app);
                case 'local':
                    return await this.listLocalBackups(app);
                case 'onedrive':
                case 'gdrive':
                    return { success: false, error: `${providerLabel(app.backupProvider)} restore is not implemented yet.` };
                default:
                    return { success: false, error: 'Unknown backup provider' };
            }
        },

        async restoreBackup(app, backupRef) {
            switch (app.backupProvider) {
                case 'github':
                    return await this.restoreFromGitHubBackup(app, backupRef);
                case 'local':
                    return await this.restoreFromLocalBackup(app, backupRef);
                case 'onedrive':
                case 'gdrive':
                    return { success: false, error: `${providerLabel(app.backupProvider)} restore is not implemented yet.` };
                default:
                    return { success: false, error: 'Unknown backup provider' };
            }
        },

        async backupToGist(app) {
            if (!app.githubToken || !app.currentProject) {
                return { success: false, error: 'No GitHub token or project selected' };
            }

            const projectId = app.currentProject.id;
            const token = app.githubToken;
            try {
                const projectData = await this.exportProjectData(app);
                if (!projectData) {
                    return { success: false, error: 'No project data' };
                }

                const filename = backupFilename;
                const description = `Writingway Auto-Backup: ${projectData.project.name}`;
                const gistId = localStorage.getItem(gistKey(projectId));

                if (gistId && /^[a-f0-9]+$/i.test(gistId)) {
                    const response = await fetch(`https://api.github.com/gists/${gistId}`, {
                        method: 'PATCH',
                        headers: {
                            'Authorization': `token ${token}`,
                            'Accept': 'application/vnd.github.v3+json',
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            description,
                            files: {
                                [filename]: {
                                    content: JSON.stringify(projectData, null, 2)
                                }
                            }
                        })
                    });

                    if (response.ok) {
                        const data = await response.json();
                        return {
                            success: true,
                            gistId: data.id,
                            url: data.html_url,
                            updated: true,
                            provider: 'github'
                        };
                    }
                    if (response.status !== 404) return { success: false, error: `HTTP ${response.status}` };
                }

                const response = await fetch('https://api.github.com/gists', {
                    method: 'POST',
                    headers: {
                        'Authorization': `token ${token}`,
                        'Accept': 'application/vnd.github.v3+json',
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        description,
                        public: false,
                        files: {
                            [filename]: {
                                content: JSON.stringify(projectData, null, 2)
                            }
                        }
                    })
                });

                if (response.ok) {
                    const data = await response.json();
                    localStorage.setItem(gistKey(projectId), data.id);
                    if (app.currentProject?.id === projectId) app.currentProjectGistId = data.id;
                    return {
                        success: true,
                        gistId: data.id,
                        url: data.html_url,
                        created: true,
                        provider: 'github'
                    };
                }

                return { success: false, error: `HTTP ${response.status}` };
            } catch (e) {
                return { success: false, error: e.message };
            }
        },

        async listGitHubBackups(app) {
            const ids = [...new Set([app.currentProjectGistId, app.legacyBackupGistId])]
                .filter(id => /^[a-f0-9]+$/i.test(id));
            if (!app.githubToken || ids.length === 0) {
                return { success: false, error: 'No GitHub token or gist ID' };
            }

            const requests = await Promise.allSettled(ids.map(async id => {
                const response = await fetch(`https://api.github.com/gists/${id}`, {
                    redirect: 'error',
                    headers: {
                        'Authorization': `token ${app.githubToken}`,
                        'Accept': 'application/vnd.github.v3+json'
                    }
                });
                if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
                const gist = await response.json();
                return (gist.history || []).map(version => ({
                    id: `${id}:${version.version}`,
                    version: version.version,
                    timestamp: version.committed_at,
                    ref: version.url,
                    user: version.user?.login || 'unknown',
                    provider: 'github'
                }));
            }));
            const successes = requests.filter(request => request.status === 'fulfilled');
            if (!successes.length) return { success: false, error: requests[0].reason.message };
            return {
                success: true,
                backups: successes.flatMap(request => request.value)
                    .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))
            };
        },

        async restoreFromGitHubBackup(app, versionUrl) {
            if (!app.githubToken) return { success: false, error: 'No GitHub token' };

            const projectId = app.currentProject?.id;
            try {
                const url = new URL(versionUrl);
                if (url.origin !== 'https://api.github.com' || url.username || url.password ||
                    !/^\/gists\/[a-f0-9]+\/[a-f0-9]+$/i.test(url.pathname)) {
                    throw new Error('Invalid GitHub backup version URL');
                }
                const response = await fetch(url, {
                    redirect: 'error',
                    headers: {
                        'Authorization': `token ${app.githubToken}`,
                        'Accept': 'application/vnd.github.v3+json'
                    }
                });

                if (!response.ok) {
                    return { success: false, error: `HTTP ${response.status}` };
                }

                const gistVersion = await response.json();
                const versions = Object.values(gistVersion.files || {}).flatMap(file => {
                    try {
                        const payload = JSON.parse(file.content);
                        return payload?.project?.id === projectId ? [payload] : [];
                    } catch { return []; }
                }).sort((left, right) => Date.parse(right.exportedAt) - Date.parse(left.exportedAt));
                const backupData = versions[0];
                if (!backupData) throw new Error('No complete backup for this project was found in that version');
                await this.restoreProjectData(app, backupData, projectId);
                return { success: true, provider: 'github' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        },

        async backupToLocalVersioning(app) {
            if (!app.currentProject) {
                return { success: false, error: 'No project selected' };
            }

            try {
                const projectData = await this.exportProjectData(app);
                if (!projectData) {
                    return { success: false, error: 'No project data' };
                }

                const response = await fetch(LOCAL_BACKUP_CREATE_ENDPOINT, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(projectData)
                });

                const result = await response.json().catch(() => ({}));
                if (!response.ok || !result.ok) {
                    return { success: false, error: result.error || `HTTP ${response.status}` };
                }

                return {
                    success: true,
                    provider: 'local',
                    backupId: result.backupId,
                    path: result.path,
                    timestamp: result.timestamp
                };
            } catch (e) {
                return { success: false, error: e.message };
            }
        },

        async listLocalBackups(app) {
            if (!app.currentProject) {
                return { success: false, error: 'No project selected' };
            }

            try {
                const query = new URLSearchParams({ projectId: String(app.currentProject.id) });
                const response = await fetch(`${LOCAL_BACKUP_LIST_ENDPOINT}?${query.toString()}`);
                const result = await response.json().catch(() => ({}));
                if (!response.ok || !result.ok) {
                    return { success: false, error: result.error || `HTTP ${response.status}` };
                }

                return {
                    success: true,
                    backups: (result.backups || []).map(backup => ({
                        id: backup.id,
                        version: backup.id,
                        timestamp: backup.timestamp,
                        ref: backup.id,
                        provider: 'local',
                        path: backup.path,
                        size: backup.size
                    }))
                };
            } catch (e) {
                return { success: false, error: e.message };
            }
        },

        async restoreFromLocalBackup(app, backupId) {
            if (!app.currentProject) {
                return { success: false, error: 'No project selected' };
            }

            const projectId = app.currentProject.id;
            try {
                const query = new URLSearchParams({
                    projectId: String(projectId),
                    backupId: String(backupId)
                });
                const response = await fetch(`${LOCAL_BACKUP_GET_ENDPOINT}?${query.toString()}`);
                const backupData = await response.json().catch(() => ({}));
                if (!response.ok || !backupData.ok) {
                    return { success: false, error: backupData.error || `HTTP ${response.status}` };
                }

                await this.restoreProjectData(app, backupData.backup, projectId);
                return { success: true, provider: 'local' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        },

        async restoreProjectData(app, backupData, projectId) {
            if (app.currentProject?.id !== projectId) throw new Error('The active project changed');
            if (window.TabSync && !window.TabSync.isPrimaryTab()) throw new Error('This tab is read-only');
            window.Generation.leaveScene(app);
            if (!await window.Save.flush(app)) throw new Error('Save your scene before restoring');
            if (app.currentProject?.id !== projectId) throw new Error('The active project changed');
            clearTimeout(app.saveTimeout);
            app.saveTimeout = null;
            await window.ProjectData.restore(projectId, backupData);
            if (app.currentProject?.id === projectId) {
                await window.ProjectManager.selectProject(app, projectId, { restored: true });
            }
        },

        startAutoBackup(app) {
            this.stopAutoBackup();
            backupIntervalId = setInterval(async () => {
                if (!this.isAutoBackupReady(app) || !app.currentProject) return;

                app.backupStatus = `Backing up to ${providerLabel(app.backupProvider)}...`;
                const result = await this.backupNow(app);
                if (result.success) {
                    app.lastBackupTime = new Date();
                    app.backupStatus = `${providerLabel(app.backupProvider)} backup complete`;
                    this.saveBackupSettings(app);
                    console.log(`✓ Auto-backup successful (${app.backupProvider})`);
                } else {
                    app.backupStatus = 'Backup failed';
                    console.error('Auto-backup failed:', result.error);
                }
            }, BACKUP_INTERVAL);
        },

        stopAutoBackup() {
            if (backupIntervalId) {
                clearInterval(backupIntervalId);
                backupIntervalId = null;
            }
        },

        saveBackupSettings(app) {
            try {
                const settings = {
                    provider: app.backupProvider,
                    enabled: app.backupEnabled,
                    token: app.rememberGitHubToken ? app.githubToken : undefined,
                    gistId: app.legacyBackupGistId,
                    username: app.githubUsername,
                    lastBackupTime: app.lastBackupTime
                };
                localStorage.setItem('writingway:backupSettings', JSON.stringify(settings));
            } catch (e) {
                console.error('Failed to save backup settings:', e);
            }
        },

        loadBackupSettings(app) {
            try {
                const saved = localStorage.getItem('writingway:backupSettings');
                if (!saved) return;

                const settings = JSON.parse(saved);
                app.backupProvider = settings.provider || 'github';
                app.backupEnabled = settings.enabled || false;
                app.githubToken = settings.token || '';
                app.rememberGitHubToken = !!settings.token;
                app.legacyBackupGistId = settings.gistId || '';
                app.githubUsername = settings.username || '';
                app.lastBackupTime = settings.lastBackupTime || null;

                if (app.backupEnabled && this.isProviderConfigured(app) && providerAvailable(app.backupProvider)) {
                    setTimeout(() => {
                        this.startAutoBackup(app);
                    }, 5000);
                }
            } catch (e) {
                console.error('Failed to load backup settings:', e);
            }
        }
    };

    window.BackupManager = BackupManager;
    window.GitHubBackup = BackupManager;
})();
