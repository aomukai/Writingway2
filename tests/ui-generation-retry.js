const assert = require('node:assert/strict');
const { run, openProject } = require('./browser-fixture');

run(async page => {
    await openProject(page);
    await page.evaluate(() => {
        const outputs = [' First draft.', null, ' Second draft.', ' Final draft.'];
        window.Generation.streamGeneration = async (prompt, emit) => {
            const text = outputs.shift();
            if (!text) throw new Error('Simulated response failure');
            emit(text);
        };
    });
    const editor = page.locator('.editor-textarea');
    const accept = page.getByRole('button', { name: 'Accept', exact: true }).filter({ visible: true });
    const retry = page.getByRole('button', { name: 'Retry', exact: true }).filter({ visible: true });
    const discard = page.getByRole('button', { name: 'Discard', exact: true }).filter({ visible: true });

    await page.locator('.beat-input').fill('A new beat');
    await page.getByTitle('Generate Text').click();
    await accept.waitFor();
    assert.equal(await editor.inputValue(), 'Manuscript. First draft.');

    await retry.click();
    await page.getByRole('alert').filter({ hasText: 'Simulated response failure' }).waitFor();
    assert.equal(await editor.inputValue(), 'Manuscript. First draft.');

    await editor.fill('Manuscript. First draft. My own ending.');
    await retry.click();
    await accept.waitFor();
    assert.equal(await editor.inputValue(), 'Manuscript. Second draft. My own ending.');
    await discard.click();
    assert.equal(await editor.inputValue(), 'Manuscript. My own ending.');

    await page.locator('.beat-input').fill('Another beat');
    await page.getByTitle('Generate Text').click();
    await accept.waitFor();
    await editor.fill('Manuscript. My own ending. Edited AI passage.');
    await discard.click();
    assert.equal(await editor.inputValue(), 'Manuscript. My own ending. Edited AI passage.');
    await accept.click();
    await accept.waitFor({ state: 'hidden' });
    console.log('Retry, failed retry, discard, edited prose and accept passed.');
});
