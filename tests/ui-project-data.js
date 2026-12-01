const assert = require('node:assert/strict');
const { run, openProject } = require('./browser-fixture');

run(async page => {
    const { project, first, second } = await openProject(page);
    const editor = page.locator('.editor-textarea');

    await page.evaluate(async id => db.scenes.update(id, { summary: 'Old summary' }), first.id);
    await editor.fill('Changed before switching.');
    await page.locator('.scene-item').filter({ hasText: 'Second scene' }).click();
    await page.waitForFunction(id => window.__test.getApp().currentScene.id === id, second.id);
    assert.equal(await editor.inputValue(), '');
    assert.deepEqual(await page.evaluate(async id => [
        (await db.content.get(id)).text, (await db.scenes.get(id)).summaryStale
    ], first.id), ['Changed before switching.', true]);

    const saveResult = await page.evaluate(async ({ first, second }) => {
        const app = window.__test.getApp();
        await db.scenes.update(second.id, { summary: 'Keep this summary' });
        app.currentScene.content = 'Failed manual save';
        const rejectSceneWrite = () => { throw new Error('Injected metadata write failure'); };
        db.scenes.hook('updating').subscribe(rejectSceneWrite);
        let failed;
        try { failed = await app.saveScene(); }
        finally { db.scenes.hook('updating').unsubscribe(rejectSceneWrite); }
        const status = app.saveStatus;
        const oldText = (await db.content.get(second.id)).text;
        const oldSummary = (await db.scenes.get(second.id)).summary;
        const saved = await app.saveScene();
        const after = await db.scenes.get(second.id);
        return { failed, status, oldText, oldSummary, saved, stale: after.summaryStale,
            unrelatedText: (await db.content.get(first.id)).text };
    }, { first, second });
    assert.deepEqual(saveResult, {
        failed: false, status: 'Save failed', oldText: '', oldSummary: 'Keep this summary',
        saved: true, stale: true, unrelatedText: 'Changed before switching.'
    });

    const disk = await page.evaluate(async () => {
        const realFetch = window.fetch;
        let request = null;
        window.fetch = (url, options) => {
            if (url !== '/api/save-project') return realFetch(url, options);
            request = JSON.parse(options.body);
            return Promise.resolve(Response.json({ ok: true, path: 'projects/test.json' }));
        };
        try {
            const app = window.__test.getApp();
            const rejectSnapshot = db.chapters.where;
            db.chapters.where = () => { throw new Error('Injected project read failure'); };
            let failure;
            try { failure = await FileSystemSave.saveCurrentProject(app); }
            finally { db.chapters.where = rejectSnapshot; }
            const sentOnFailure = request !== null;
            const saved = await FileSystemSave.saveCurrentProject(app);
            return { sentOnFailure, failed: !failure.ok, saved: saved.ok, count: request.scenes.length,
                text: Object.values(request.sceneContents) };
        } finally {
            window.fetch = realFetch;
        }
    });
    assert.deepEqual(disk, {
        sentOnFailure: false, failed: true, saved: true, count: 2,
        text: ['Changed before switching.', 'Failed manual save']
    });

    const restored = await page.evaluate(async ({ project, first, second }) => {
        const snapshot = await ProjectData.snapshot(project.id);
        const otherId = 'another-project';
        await db.projects.add({ id: otherId });
        await db.scenes.add({ id: 'collision', projectId: otherId });
        const failed = await ProjectData.restore(project.id, {
            ...snapshot,
            scenes: [...snapshot.scenes, { id: 'collision', projectId: project.id }],
            sceneContents: { ...snapshot.sceneContents, collision: 'wrong project' }
        }).then(() => false, () => true);
        const original = (await db.content.get(first.id)).text;
        const keep = (await db.scenes.get('collision')).projectId;
        const next = {
            ...snapshot, scenes: snapshot.scenes.filter(scene => scene.id === first.id),
            sceneContents: { [first.id]: 'Restored manuscript' }
        };
        await BackupManager.restoreProjectData(window.__test.getApp(), next, project.id);
        const deleted = (await db.content.get(second.id)) === undefined;
        const text = (await db.content.get(first.id)).text;
        const loaded = window.__test.getApp().currentScene.content;
        for (const table of ['codex', 'promptHistory', 'workshopSessions', 'prompts', 'compendium']) {
            await db[table].add({ id: 'owned', projectId: project.id });
            await db[table].add({ id: 'other', projectId: otherId });
        }
        await window.__test.getApp().deleteProject(project.id);
        const residual = await Promise.all(db.tables.filter(table => !['projects', 'content'].includes(table.name))
            .map(table => table.where('projectId').equals(project.id).count()));
        const unrelated = await db.workshopSessions.get('other');
        return { failed, original, keep, deleted, text, loaded, residual: residual.reduce((a, b) => a + b, 0),
            manuscriptDeleted: !(await db.content.get(first.id)), unrelated: unrelated.projectId };
    }, { project, first, second });
    assert.deepEqual(restored, {
        failed: true, original: 'Changed before switching.', keep: 'another-project', deleted: true,
        text: 'Restored manuscript', loaded: 'Restored manuscript', residual: 0, manuscriptDeleted: true, unrelated: 'another-project'
    });

    const safe = await page.evaluate(() => {
        const app = window.__test.getApp();
        const preview = app.markdownToHtml(
            '# Heading\n\n[a](javascript:alert(1)) [good](https://example.org) ' +
            '<strong x-init="window.injected = true" onclick="alert(1)">text</strong><svg><script>bad</script></svg>'
        );
        const content = document.createElement('template');
        content.innerHTML = preview;
        return {
            heading: content.content.querySelector('h1').textContent,
            links: [...content.content.querySelectorAll('a')].map(link => link.getAttribute('href')),
            executable: !!content.content.querySelector('script, svg, [onclick], [x-init]')
        };
    });
    assert.deepEqual(safe, { heading: 'Heading', links: [null, 'https://example.org'], executable: false });
    const credentialStorage = await page.evaluate(() => {
        const app = { aiApiKey: 'fake-api-key', githubToken: 'fake-token' };
        const read = () => [
            JSON.parse(localStorage.getItem('writingway:aiSettings')).apiKey || null,
            JSON.parse(localStorage.getItem('writingway:backupSettings')).token || null
        ];
        AISettings.saveGenerationParams(app);
        BackupManager.saveBackupSettings(app);
        const sessionOnly = read();
        app.rememberAIKey = app.rememberGitHubToken = true;
        AISettings.saveGenerationParams(app);
        BackupManager.saveBackupSettings(app);
        return { sessionOnly, remembered: read() };
    });
    assert.deepEqual(credentialStorage, { sessionOnly: [null, null], remembered: ['fake-api-key', 'fake-token'] });
    console.log('Atomic saves, disk snapshot failure, summary invalidation, restore rollback, project deletion and markdown passed.');
});
