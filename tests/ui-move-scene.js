const assert = require('node:assert/strict');
const { run, openProject } = require('./browser-fixture');

run(async page => {
    const { project, first } = await openProject(page);
    const result = await page.evaluate(async ({ project, first }) => {
        const target = await window.__test.seedChapter(project.id, 'Destination');
        const app = window.__test.getApp();
        await app.loadChapters();
        await app.moveSceneToChapter(first.id, target.id);
        return { expected: target.id, actual: (await db.scenes.get(first.id)).chapterId };
    }, { project, first });
    assert.equal(result.actual, result.expected);
    console.log('Move scene passed.');
});
