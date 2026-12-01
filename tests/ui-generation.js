const assert = require('node:assert/strict');
const { run, openProject } = require('./browser-fixture');

run(async page => {
    const { first, second } = await openProject(page);
    const beat = page.locator('.beat-input');
    const editor = page.locator('.editor-textarea');
    const generate = page.getByTitle('Generate Text');
    const stop = page.getByRole('button', { name: 'Stop generation' });
    await page.evaluate(() => {
        window.Generation.streamGeneration = async (prompt, emit, app, { signal }) => {
            emit(' Partial');
            await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
            window.testGenerationAborted = signal.aborted;
            signal.throwIfAborted();
        };
    });

    await beat.fill('Continue the scene');
    await generate.click();
    await page.getByText('Partial', { exact: true }).waitFor();
    assert.equal(await editor.inputValue(), 'Manuscript.');
    await stop.click();
    await stop.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await page.evaluate(() => window.testGenerationAborted), true);
    assert.equal(await beat.inputValue(), 'Continue the scene');

    await generate.click();
    await stop.waitFor();
    await page.locator('.scene-item').filter({ hasText: 'Second scene' }).click();
    await stop.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await editor.inputValue(), '');
    assert.deepEqual(await page.evaluate(async ({ first, second }) => [
        (await db.content.get(first.id)).text, (await db.content.get(second.id)).text
    ], { first, second }), ['Manuscript.', '']);
    console.log('Generation preview, cancellation and scene switch passed.');
});
