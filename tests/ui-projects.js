const assert = require('node:assert/strict');
const { run, openProject } = require('./browser-fixture');

run(async page => {
    const { project } = await openProject(page);
    assert.equal(await page.evaluate(() => window.__test.getApp().currentProject.id), project.id);
    assert.equal(await page.evaluate(() => localStorage.getItem('writingway:lastProject')), project.id);
    await page.reload();
    await page.waitForFunction(() => window.__test?.getApp()?.appReady);
    await page.getByRole('heading', { name: 'Test manuscript' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('writingway:lastProject')), project.id);
    console.log('Project selection and project library passed.');
});
