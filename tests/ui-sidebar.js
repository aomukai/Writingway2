const { run, openProject } = require('./browser-fixture');

run(async page => {
    await openProject(page);
    const scene = page.locator('.scene-item').filter({ hasText: 'First scene' });
    await scene.waitFor();
    await page.getByTitle('Chapter actions').click();
    await page.getByRole('button', { name: /Collapse/ }).click();
    await scene.waitFor({ state: 'hidden' });
    await page.getByTitle('Chapter actions').click();
    await page.getByRole('button', { name: /Expand/ }).click();
    await scene.waitFor();
    console.log('Chapter expand and collapse passed.');
});
