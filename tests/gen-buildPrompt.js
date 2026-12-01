const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sandbox = { window: {}, console: { debug() {}, warn: console.warn } };
vm.createContext(sandbox);
for (const file of ['src/generation.js', 'src/modules/beat-mentions.js', 'src/modules/context-panel.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), sandbox, { filename: file });
}
const { buildPrompt } = sandbox.window.Generation;

function checkBeat(input, expected, options = {}) {
    for (const preview of [false, true]) {
        const prompt = buildPrompt(input, '', { ...options, preview });
        const user = prompt.messages.find(m => m.role === 'user').content;
        const block = '\n\nBEAT TO EXPAND:\n' + expected + '\n\nWrite the next 2-3 paragraphs:';
        assert.ok(user.endsWith(block), 'Incorrect beat: ' + input);
        assert.ok(prompt.asString().includes(block));
        for (const entry of options.compendiumEntries || []) {
            assert.ok(user.includes('-- ' + entry.title + ' --\n' + entry.body + '\n'));
        }
        for (const scene of options.sceneSummaries || []) {
            assert.ok(user.includes('-- ' + scene.title + ' --\n' + scene.summary + '\n'));
        }
    }
}

async function run() {
    const baseline = buildPrompt('She grabs her coat.', 'Alice sat by the window.', {
        povCharacter: 'Alice', pov: '1st person', tense: 'present'
    });
    for (const value of ['Alice', '1st person', 'present tense']) {
        assert.ok(baseline.messages[0].content.includes(value));
    }
    assert.ok(baseline.messages[1].content.includes('Alice sat by the window.'));
    for (const [input, expected] of [
        ['Let @[Foo] attack @[Bar]', 'Let Foo attack Bar'],
        ['Recall #[The First Battle].', 'Recall The First Battle.'],
        ['@[Alice] remembers #[The First Battle].', 'Alice remembers The First Battle.'],
        ["@[Alice]'s hand touches @[Bob]'s shoulder.", "Alice's hand touches Bob's shoulder."],
        ['@[Alice] calls @[Alice].', 'Alice calls Alice.'],
        ['@[山田 花子] remembers #[夜の街].', '山田 花子 remembers 夜の街.'],
        ['  @[Foo]\n attacks   @[Bar].  ', 'Foo attacks Bar.'],
        ['Write to foo@example.com about #42.', 'Write to foo@example.com about #42.'],
        ['Keep [ordinary brackets] intact.', 'Keep [ordinary brackets] intact.'],
        ['An incomplete @[mention', 'An incomplete @[mention'],
        ['Meet @[] and #[].', 'Meet @[] and #[].'],
        ['She grabs her coat.', 'She grabs her coat.']
    ]) checkBeat(input, expected);

    const foo = { id: 'foo', title: 'Foo', body: 'Foo is a knight.' };
    const bar = { id: 'bar', title: 'Bar', body: 'Bar is a mage.' };
    const scene = { id: 'battle', title: 'The First Battle', summary: 'They fought before.' };
    const rows = items => ({
        where: () => ({ equals: () => ({ toArray: async () => items }) })
    });
    sandbox.db = { compendium: rows([foo, bar]), scenes: rows([scene]) };
    const app = {
        currentProject: { id: 'test-project' },
        beatCompendiumMap: { Foo: 'foo', Bar: 'bar' },
        beatSceneMap: { 'The First Battle': 'battle' }
    };
    const rawBeat = 'Let @[Foo] attack @[Bar] again, as in #[The First Battle]. @[Foo] wins.';
    const resolver = sandbox.window.ContextPanel;
    const compendiumEntries = await resolver.resolveCompendiumEntriesFromBeat(app, rawBeat);
    const sceneSummaries = await resolver.resolveSceneSummariesFromBeat(app, rawBeat);
    assert.equal(compendiumEntries.length, 2);
    assert.equal(compendiumEntries[0].id, 'foo');
    assert.equal(compendiumEntries[1].id, 'bar');
    assert.equal(sceneSummaries.length, 1);
    assert.equal(sceneSummaries[0].id, scene.id);
    assert.equal(sceneSummaries[0].title, scene.title);
    assert.equal(sceneSummaries[0].summary, scene.summary);
    checkBeat(rawBeat, 'Let Foo attack Bar again, as in The First Battle. Foo wins.', {
        compendiumEntries, sceneSummaries
    });
    assert.equal((await resolver.resolveCompendiumEntriesFromBeat(app, rawBeat)).length, 2);
    const sameTitle = { id: 'earlier-battle', title: scene.title, summary: 'Another fight.' };
    const panelScene = { ...scene, summary: 'Full manuscript context' };
    const prompt = await sandbox.window.Generation.buildBeatPrompt({
        ...app,
        resolveProsePromptInfo: async () => ({}),
        buildContextFromPanel: async () => ({ compendiumEntries: [foo], sceneSummaries: [panelScene, sameTitle] }),
        resolveCompendiumEntriesFromBeat: beat => resolver.resolveCompendiumEntriesFromBeat({ ...app, beatCompendiumMap: {} }, beat),
        resolveSceneSummariesFromBeat: beat => resolver.resolveSceneSummariesFromBeat({ ...app, beatSceneMap: {} }, beat)
    }, rawBeat, '');
    const context = prompt.messages[1].content;
    assert.equal(context.match(/-- Foo --/g).length, 1);
    assert.equal(context.match(/-- The First Battle --/g).length, 2);
    assert.ok(context.includes('Full manuscript context'));
    assert.ok(!context.includes('They fought before.'));
    console.log('Generation.buildPrompt regression tests passed.');
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
