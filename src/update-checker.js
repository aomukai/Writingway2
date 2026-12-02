// Update Checker Module
// Checks for new versions on GitHub based on latest commit date
// Integrates with local updater service for one-click updates
(function () {
    const UpdateChecker = {
        // Build timestamp - update this when you push a new version
        // This represents when this version was created
        buildDate: new Date('2026-12-02T05:45:10Z').getTime(), // Update before each push

        // GitHub repository info
        repoOwner: 'aomukai',
        repoName: 'Writingway2',
        branch: 'main',

        // Updater service endpoint
        updaterUrl: '/api/update',

        /**
         * Check for updates by comparing commit dates
         * @returns {Promise<Object|null>} Update info or null if no update
         */
        async checkForUpdates() {
            try {
                // Fetch latest commit from the main branch
                const response = await fetch(`https://api.github.com/repos/${this.repoOwner}/${this.repoName}/commits/${this.branch}`);
                if (!response.ok) {
                    throw new Error(`GitHub returned HTTP ${response.status}`);
                }

                const commit = await response.json();
                const commitDate = new Date(commit.commit.committer.date).getTime();

                // If buildDate is invalid (still has placeholder), use a very old date
                const localBuildDate = isNaN(this.buildDate) ? 0 : this.buildDate;

                const status = await this.getUpdateStatus();
                if (commit.sha !== status?.appliedSha && commitDate > localBuildDate) {
                    const commitShort = commit.sha.substring(0, 7);
                    return {
                        version: commitShort,
                        sha: commit.sha,
                        commitDate: new Date(commitDate).toLocaleDateString(),
                        message: commit.commit.message.split('\n')[0], // First line only
                        url: commit.html_url,
                        downloadUrl: `https://github.com/${this.repoOwner}/${this.repoName}/archive/${commit.sha}.zip`,
                        notes: `Latest commit: ${commit.commit.message}`,
                        publishedAt: new Date(commitDate).toLocaleDateString()
                    };
                }

                return null; // No update available
            } catch (error) {
                throw new Error('Could not check for updates', { cause: error });
            }
        },

        async getUpdateStatus() {
            try {
                const response = await fetch(`${this.updaterUrl}/status`, {
                    signal: AbortSignal.timeout(2000)
                });
                return response.ok ? await response.json() : null;
            } catch {
                return null;
            }
        },

        /**
         * Download update via the updater service
         * @returns {Promise<{success: boolean, message: string}>}
         */
        async downloadUpdate(sha) {
            try {
                const response = await fetch(`${this.updaterUrl}/download`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sha })
                });

                const data = await response.json();

                if (response.ok && data.ok) {
                    return { success: true, message: data.message || 'Downloaded. Restart to apply.' };
                } else {
                    return { success: false, message: data.error || 'Download failed' };
                }
            } catch (error) {
                if (error.name === 'TypeError' && error.message.includes('fetch')) {
                    return { success: false, message: 'Updater service not running. Please restart Writingway.' };
                }
                return { success: false, message: `Error: ${error.message}` };
            }
        },

        /**
         * Clear the staged download and refresh its UI state.
         */
        async clearUpdate(app) {
            try {
                const response = await fetch(`${this.updaterUrl}/clear`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
                });
                const data = await response.json();
                if (!response.ok || !data.ok) throw new Error(data.error || 'Could not clear the staged update');
                app.updateAvailable.updateStaged = false;
                app.updateAvailable.downloadSuccess = false;
                app.updateAvailable.downloadError = null;
            } catch (error) {
                app.updateAvailable.downloadError = error.message;
            }
        },

        /**
         * Show update notification to user
         * @param {Object} app - Alpine app instance
         * @param {Object} updateInfo - Update information
         */
        async showUpdateDialog(app, updateInfo) {
            if (!updateInfo) return;

            // Check if updater service is available
            const status = await this.getUpdateStatus();
            const updaterAvailable = status?.ok === true;
            const updateStaged = status?.ready === true;

            app.updateAvailable = {
                ...updateInfo,
                updaterAvailable,
                updateStaged,
                downloading: false,
                downloadError: null,
                downloadSuccess: false
            };
            app.showUpdateDialog = true;
        },

        /**
         * Handle download button click
         * @param {Object} app - Alpine app instance
         */
        async handleDownload(app) {
            if (!app.updateAvailable) return;

            app.updateAvailable.downloading = true;
            app.updateAvailable.downloadError = null;
            app.updateAvailable.downloadSuccess = false;

            const result = await this.downloadUpdate(app.updateAvailable.sha);

            app.updateAvailable.downloading = false;

            if (result.success) {
                app.updateAvailable.downloadSuccess = true;
                app.updateAvailable.updateStaged = true;
            } else {
                app.updateAvailable.downloadError = result.message;
            }
        },

        /**
         * Check for updates and notify user if available
         * @param {Object} app - Alpine app instance
         * @param {boolean} silent - If true, don't show "no updates" message
         */
        async checkAndNotify(app, silent = true) {
            try {
                app.checkingForUpdates = true;
                const updateInfo = await this.checkForUpdates();

                if (updateInfo) {
                    await this.showUpdateDialog(app, updateInfo);
                } else if (!silent) {
                    alert('✓ You are running the latest version of Writingway!');
                }
            } catch (error) {
                if (!silent) {
                    alert('Could not check for updates. Please check your internet connection.');
                }
            } finally {
                app.checkingForUpdates = false;
            }
        }
    };

    // Export to window
    window.UpdateChecker = UpdateChecker;
})();
