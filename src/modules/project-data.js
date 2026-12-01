// Shared project-scoped IndexedDB operations for snapshots, restores and deletion.
(function () {
    const collections = ['chapters', 'scenes', 'compendium', 'prompts', 'codex', 'promptHistory', 'workshopSessions'];
    const projectRows = (name, id) => db[name].where('projectId').equals(id);
    const tables = () => [db.projects, db.content, ...collections.map(name => db[name])];

    async function snapshot(projectId) {
        return db.transaction('r', tables(), async () => {
            const project = await db.projects.get(projectId);
            if (!project) throw new Error('Project not found');
            const data = { version: '2.1-filesystem', exportedAt: new Date().toISOString(), project };
            for (const name of collections) {
                const rows = projectRows(name, projectId);
                data[name] = ['chapters', 'scenes'].includes(name) ? await rows.sortBy('order') : await rows.toArray();
            }
            const content = await db.content.bulkGet(data.scenes.map(scene => scene.id));
            data.sceneContents = Object.fromEntries(data.scenes.map((scene, index) => [scene.id, content[index]?.text ?? '']));
            return data;
        });
    }

    async function remove(projectId) {
        return db.transaction('rw', tables(), async () => {
            await db.content.bulkDelete(await projectRows('scenes', projectId).primaryKeys());
            for (const name of collections) await projectRows(name, projectId).delete();
            await db.projects.delete(projectId);
        });
    }

    async function restore(projectId, data) {
        if (!projectId || data?.project?.id !== projectId ||
            !Array.isArray(data.chapters) || !Array.isArray(data.scenes) ||
            !data.sceneContents || typeof data.sceneContents !== 'object' || Array.isArray(data.sceneContents)) {
            throw new Error('Backup data is incomplete or belongs to a different project');
        }
        const rows = [];
        for (const name of collections) {
            if (!Object.hasOwn(data, name)) continue;
            const records = data[name];
            if (!Array.isArray(records) ||
                records.some(row => !row || !['string', 'number'].includes(typeof row.id) ||
                    row.id === '' || row.projectId !== projectId) ||
                new Set(records.map(row => row.id)).size !== records.length) {
                throw new Error(`Invalid ${name} in backup`);
            }
            rows.push([name, records]);
        }

        const ids = new Set(data.scenes.map(scene => String(scene.id)));
        const content = Object.entries(data.sceneContents);
        if (content.length !== ids.size || content.some(([id, text]) => !ids.has(id) || typeof text !== 'string')) {
            throw new Error('Backup scene contents do not match its scenes');
        }

        await db.transaction('rw', tables(), async () => {
            const existingScenes = await projectRows('scenes', projectId).toArray();
            const updatedAt = Math.max(Date.now(), ...existingScenes.map(scene => (scene.updatedAt || 0) + 1));
            await db.content.bulkDelete(existingScenes.map(scene => scene.id));
            for (const [name, records] of rows) {
                await projectRows(name, projectId).delete();
                // add, rather than put, so an ID collision with another project aborts the restore.
                await db[name].bulkAdd(records.map(row => ({ ...row, updatedAt })));
            }
            await db.content.bulkAdd(data.scenes.map(({ id }) => {
                const text = data.sceneContents[id];
                return { sceneId: id, text, wordCount: text.trim() ? text.trim().split(/\s+/).length : 0, updatedAt };
            }));
            await db.projects.put({ ...data.project, updatedAt });
        });
    }

    window.ProjectData = { snapshot, remove, restore };
})();
