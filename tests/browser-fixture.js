const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const { resolve } = require('node:path');

async function withApp(test) {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(10000);
        const errors = [];
        const failedRequests = [];
        page.on('requestfailed', request => {
            failedRequests.push(`${request.url()} (${request.failure()?.errorText})`);
        });
        page.on('pageerror', error => { errors.push(error.stack || error.message); });
        page.on('dialog', async dialog => { await dialog.accept(); });
        await page.route('https://api.github.com/**', route => route.fulfill({
            status: 200,
            json: { sha: '0'.repeat(40), commit: { committer: { date: '2000-01-01T00:00:00Z' } } }
        }));
        await page.goto(process.env.APP_URL || pathToFileURL(resolve('main.html')).href);
        try {
            await page.waitForFunction(() => window.__test?.getApp()?.appReady, null, { timeout: 30000 });
        } catch (error) {
            const startupStatus = await page.locator('#loadingStatus').textContent({ timeout: 2000 }).catch(() => 'unknown');
            const details = [...errors, ...failedRequests].join('\n');
            throw new Error(`App startup did not finish (${startupStatus})\n${details}`, { cause: error });
        }
        await page.locator('#loadingScreen').waitFor({ state: 'hidden' });
        await test(page);
        if (errors.length) throw new Error(errors.join('\n'));
    } finally {
        await browser.close();
    }
}

async function openProject(page) {
    return page.evaluate(async () => {
        const project = await window.__test.seedProject('Test manuscript');
        const chapter = await window.__test.seedChapter(project.id, 'First chapter');
        const first = await window.__test.seedScene(project.id, chapter.id, 'First scene');
        const second = await window.__test.seedScene(project.id, chapter.id, 'Second scene');
        await db.content.update(first.id, { text: 'Manuscript.' });
        await window.__test.getApp().openProject(project.id);
        window.__test.getApp().aiStatus = 'ready';
        return { project, chapter, first, second };
    });
}

function run(test) {
    withApp(test).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}

module.exports = { run, openProject };
