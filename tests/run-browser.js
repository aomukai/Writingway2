const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const smoke = ['smoke.js'];
const ui = ['ui-generation.js', 'ui-generation-retry.js', 'ui-move-scene.js', 'ui-sidebar.js',
    'ui-projects.js', 'unit-compendium.js', 'unit-normalizeOrders.js', 'unit-saveScene.js', 'ui-project-data.js'];
const mode = process.argv[2];
const scripts = mode === 'smoke' ? smoke : mode === 'ui' ? ui : mode ? [mode] : [...smoke, ...ui];

function waitForServer(server) {
    const lines = readline.createInterface({ input: server.stdout });
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('App server did not start')), 10000);
        server.once('error', reject);
        server.once('exit', code => {
            clearTimeout(timer);
            reject(new Error(`App server exited with code ${code}`));
        });
        lines.on('line', line => {
            const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
            if (url) {
                clearTimeout(timer);
                resolve(url + '/main.html');
            }
        });
    });
}

async function run() {
    const server = process.env.APP_URL ? null : spawn(python, [
        '-c', "import runpy, sys; sys.path.insert(0, 'tools'); runpy.run_path('tools/writingway-server.py')['main'](0)"
    ], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
        const url = process.env.APP_URL || await waitForServer(server);
        for (const script of scripts) {
            await new Promise((resolve, reject) => {
                const processEnv = { ...process.env, APP_URL: url };
                const child = spawn(process.execPath, [path.join(__dirname, script)], { env: processEnv, stdio: 'inherit' });
                child.once('error', reject);
                child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${script} failed (${code})`)));
            });
        }
    } finally {
        server?.kill();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
