const assert = require('node:assert/strict');
const { run } = require('./browser-fixture');

run(async page => {
    assert.deepEqual(await page.evaluate(() => ({
        database: typeof Dexie,
        archive: typeof JSZip,
        appReady: window.__test.getApp().appReady
    })), { database: 'function', archive: 'function', appReady: true });
    console.log('Offline assets and application startup passed.');
});
