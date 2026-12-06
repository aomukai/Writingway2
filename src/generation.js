// Generation helpers module
// Exposes window.Generation with:
// - buildPrompt(beat, sceneContext, options) => string
// - streamGeneration(prompt, onToken(token)) => Promise<void>
(function () {
    function buildPrompt(beat, sceneContext, options = {}) {
        const povName = (options.povCharacter && options.povCharacter.trim()) ? options.povCharacter.trim() : 'the protagonist';
        const tenseText = (options.tense === 'present') ? 'present tense' : 'past tense';
        const povText = options.pov || '3rd person limited';
        const povSentence = `You are a co-author tasked with assisting your partner. You are writing a story from the point of view of ${povName} in ${tenseText}, in ${povText}.`;

        // Use custom system prompt if provided, otherwise fall back to default
        let systemPrompt;
        if (options.systemPrompt && typeof options.systemPrompt === 'string' && options.systemPrompt.trim()) {
            // Replace placeholders in custom system prompt
            systemPrompt = options.systemPrompt.trim()
                .replace(/\{povName\}/gi, povName)
                .replace(/\{tense\}/gi, tenseText)
                .replace(/\{pov\}/gi, povText);
        } else {
            // Default fallback system prompt
            systemPrompt = `${povSentence} You are a creative writing assistant. The author provides a BEAT (what happens next) and you expand it into vivid, engaging prose. Write 2-3 paragraphs that bring the beat to life. Match the author's tone and style. Use sensory details. Show, don't tell.`;
        }

        let contextText = '';
        if (sceneContext && sceneContext.length > 0) {
            // Include the full scene context - modern models have large context windows
            contextText = `\n\nCURRENT SCENE SO FAR:\n${sceneContext}`;
        }

        // If a prose prompt template is provided, include it before the BEAT so the model can use it.
        // When `options.preview === true` we avoid adding explicit debug markers so the preview is cleaner.
        let proseTemplateText = '';
        if (options.prosePrompt && typeof options.prosePrompt === 'string' && options.prosePrompt.trim()) {
            if (options.preview) {
                proseTemplateText = `\n\n${options.prosePrompt.trim()}`;
            } else {
                // Add explicit markers to make the template visible during debugging/inspection
                proseTemplateText = `\n\n--- PROMPT TEMPLATE START ---\n${options.prosePrompt.trim()}\n--- PROMPT TEMPLATE END ---`;
            }
        }

        // If compendium entries are provided, include them as references before the BEAT.
        let compendiumText = '';
        if (options.compendiumEntries && Array.isArray(options.compendiumEntries) && options.compendiumEntries.length > 0) {
            compendiumText = '\n\nCOMPENDIUM REFERENCES:\n';
            for (const ce of options.compendiumEntries) {
                try {
                    const title = ce.title || ('entry ' + (ce.id || ''));
                    const body = ce.body || ce.description || '';
                    compendiumText += `\n-- ${title} --\n${body}\n`;
                } catch (e) { /* ignore */ }
            }
        }

        // If scene summaries are provided, include them as context before the BEAT.
        let sceneSummariesText = '';
        if (options.sceneSummaries && Array.isArray(options.sceneSummaries) && options.sceneSummaries.length > 0) {
            sceneSummariesText = '\n\nPREVIOUS SCENES:\n';
            for (const scene of options.sceneSummaries) {
                try {
                    const title = scene.title || 'Untitled Scene';
                    const summary = scene.summary || '';
                    if (summary) {
                        sceneSummariesText += `\n-- ${title} --\n${summary}\n`;
                    }
                } catch (e) { /* ignore */ }
            }
        }

        let userContent = `${contextText}${proseTemplateText}`;
        if (compendiumText) {
            userContent += compendiumText;
        }
        if (sceneSummariesText) {
            userContent += sceneSummariesText;
        }

        // Strip mention markup while preserving titles in beat instructions
        let cleanedBeat = beat;
        // Preserve @[Title] compendium titles
        cleanedBeat = cleanedBeat.replace(/@\[([^\]]+)\]/g, '$1');
        // Preserve #[Title] scene titles
        cleanedBeat = cleanedBeat.replace(/#\[([^\]]+)\]/g, '$1');
        // Clean up extra whitespace
        cleanedBeat = cleanedBeat.replace(/\s+/g, ' ').trim();

        userContent += `\n\nBEAT TO EXPAND:\n${cleanedBeat}\n\nWrite the next 2-3 paragraphs:`;

        // Return object with both messages array (for APIs) and string format (for local)
        const result = {
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userContent }
            ],
            // Legacy string format for local models with chat template
            asString: function () {
                return `<|im_start|>system\n${systemPrompt}<|im_end|>\n<|im_start|>user\n${userContent}<|im_end|>\n<|im_start|>assistant\n`;
            }
        };
        return result;
    }

    async function streamGeneration(prompt, onToken, app, { signal } = {}) {
        // Get AI settings from app if provided
        const aiMode = app?.aiMode || 'local';
        const aiProvider = app?.aiProvider || 'anthropic';
        const aiApiKey = app?.aiApiKey || '';
        const aiModel = app?.aiModel || '';
        const aiPort = (window.WritingwayConfig && window.WritingwayConfig.aiPort) || 8080;
        const aiEndpoint = app?.aiEndpoint || ('http://localhost:' + aiPort);
        const useProviderDefaults = app?.useProviderDefaults || false;
        const temperature = app?.temperature || 0.8;
        const maxTokens = app?.maxTokens || 300;

        // Convert prompt to appropriate format
        let promptStr = prompt;
        let messages = null;

        if (typeof prompt === 'object' && prompt.messages) {
            // buildPrompt() result with messages and asString()
            messages = prompt.messages;
            if (aiMode === 'local') {
                // Use string format for local server
                promptStr = prompt.asString();
            }
        } else if (Array.isArray(prompt)) {
            // Raw messages array (e.g., from workshop chat)
            messages = prompt;
            if (aiMode === 'local') {
                // Convert messages array to ChatML format for local server
                promptStr = messagesToChatML(messages);
            }
        }

        if (aiMode === 'api') {
            // API Mode - use configured provider with messages
            return await streamGenerationAPI(messages || promptStr, onToken, aiProvider, aiApiKey, aiModel, aiEndpoint, temperature, maxTokens, app, useProviderDefaults, signal);
        } else {
            // Local Mode - use llama-server with string prompt
            return await streamGenerationLocal(promptStr, onToken, aiEndpoint, temperature, maxTokens, useProviderDefaults, signal);
        }
    }

    /**
     * Convert messages array to ChatML format string
     * @param {Array} messages - Array of {role, content} objects
     * @returns {string} - Formatted ChatML string
     */
    function messagesToChatML(messages) {
        if (!Array.isArray(messages)) return '';

        let result = '';
        for (const msg of messages) {
            result += `<|im_start|>${msg.role}\n${msg.content}<|im_end|>\n`;
        }
        // Add assistant start tag for completion
        result += '<|im_start|>assistant\n';
        return result;
    }

    async function streamGenerationLocal(prompt, onToken, endpoint, temperature, maxTokens, useProviderDefaults, signal) {
        // Local llama-server completion
        const requestBody = {
            prompt: prompt,
            top_p: 0.9,
            stop: ['<|im_end|>', '<|endoftext|>', '\n\n\n\n', 'USER:', 'HUMAN:'],
            stream: true
        };

        // Only include temperature and maxTokens if not using provider defaults
        if (!useProviderDefaults) {
            requestBody.n_predict = maxTokens || 300;
            requestBody.temperature = temperature || 0.8;
        }

        const response = await fetch(endpoint.replace(/\/+$/, '') + '/completion', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
            signal
        });
        return readResponse(response, 'local', onToken, signal);
    }

    async function streamGenerationAPI(prompt, onToken, provider, apiKey, model, customEndpoint, temperature, maxTokens, app, useProviderDefaults, signal) {
        // API Mode - construct request based on provider
        let url, headers, body;

        // Convert prompt to messages if needed
        let messages;
        if (Array.isArray(prompt)) {
            messages = prompt;
        } else if (typeof prompt === 'string') {
            messages = [{ role: 'user', content: prompt }];
        } else {
            messages = [{ role: 'user', content: String(prompt) }];
        }

        const temp = temperature || 0.8;
        const maxTok = maxTokens || 300;

        // Check if user has explicitly forced non-streaming mode
        const userForcedNonStreaming = app?.forceNonStreaming || false;

        // Detect thinking models that don't support streaming
        // This includes known patterns and can be expanded as new models emerge
        // TODO: Consider adding a user-facing "Force non-streaming" toggle in AI settings
        // for models that aren't auto-detected but still need it
        const modelLower = (model || '').toLowerCase();
        const isThinkingModel = model && (
            // OpenAI o-series (o1, o3, o4, etc.)
            /\bo[0-9](?:[-_]|$)/.test(modelLower) ||
            // Explicit reasoning/thinking indicators
            modelLower.includes('reasoning') ||
            modelLower.includes('think') ||
            modelLower.includes('thought') ||
            // Known thinking model families
            modelLower.includes('deepseek-reasoner') ||
            modelLower.includes('qwq') ||
            modelLower.includes('r1') && modelLower.includes('deepseek')
        );

        const shouldDisableStreaming = userForcedNonStreaming || isThinkingModel;

        if (provider === 'openrouter') {
            url = 'https://openrouter.ai/api/v1/chat/completions';
            headers = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`,
                'X-Title': 'Writingway'
            };
            body = {
                model: model || 'google/gemini-2.5-flash',
                messages: messages,
                stream: !shouldDisableStreaming // Disable streaming for thinking models or if forced
            };
            // Only include temperature/max_tokens if not using provider defaults
            if (!useProviderDefaults) {
                body.temperature = temp;
                body.max_tokens = maxTok;
            }
        } else if (provider === 'anthropic') {
            url = 'https://api.anthropic.com/v1/messages';
            headers = {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01'
            };
            body = {
                model: model || 'claude-3-5-sonnet-20241022',
                messages: messages.filter(message => message.role !== 'system'),
                system: messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n'),
                stream: !userForcedNonStreaming
            };
            // Only include temperature/max_tokens if not using provider defaults
            if (!useProviderDefaults) {
                body.temperature = temp;
                body.max_tokens = maxTok;
            } else {
                // Anthropic requires max_tokens to be set, use a high default
                body.max_tokens = 4096;
            }
        } else if (provider === 'openai') {
            url = 'https://api.openai.com/v1/chat/completions';
            headers = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            };
            body = {
                model: model || 'gpt-4o-mini',
                messages: messages,
                stream: !shouldDisableStreaming // Disable streaming for thinking models or if forced
            };
            // Only include temperature/max_tokens if not using provider defaults
            if (!useProviderDefaults) {
                body.temperature = temp;
                body.max_tokens = maxTok;
            }
        } else if (provider === 'google') {
            // Google AI uses a different API format - extract text from messages
            const text = messages.map(m => m.content).join('\n\n');
            url = `https://generativelanguage.googleapis.com/v1beta/models/${model || 'gemini-2.5-flash'}:streamGenerateContent?alt=sse`;
            headers = { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey };
            body = {
                contents: [{ parts: [{ text: text }] }]
            };
            // Only include generationConfig if not using provider defaults
            if (!useProviderDefaults) {
                body.generationConfig = {
                    temperature: temp,
                    maxOutputTokens: maxTok
                };
            }
        } else if (provider === 'nanogpt') {
            // NanoGPT uses OpenAI-compatible API
            // Normalize endpoint: strip trailing slashes
            let endpoint = (customEndpoint || 'https://nano-gpt.com/api').replace(/\/+$/, '');
            url = `${endpoint}/chat/completions`;
            headers = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            };
            body = {
                model: model,
                messages: messages,
                stream: !shouldDisableStreaming
            };
            // Only include temperature/max_tokens if not using provider defaults
            if (!useProviderDefaults) {
                body.temperature = temp;
                body.max_tokens = maxTok;
            }
        } else if (provider === 'lmstudio') {
            // LM Studio uses OpenAI-compatible API
            // Normalize endpoint: strip trailing slashes and any /v1/* paths
            let endpoint = (customEndpoint || 'http://localhost:1234').replace(/\/+$/, '');
            endpoint = endpoint.replace(/\/v1(\/.*)?$/, '');
            url = `${endpoint}/v1/chat/completions`;
            headers = {
                'Content-Type': 'application/json'
            };
            body = {
                model: model,
                messages: messages,
                stream: !shouldDisableStreaming
            };
            // Only include temperature/max_tokens if not using provider defaults
            if (!useProviderDefaults) {
                body.temperature = temp;
                body.max_tokens = maxTok;
            }
        } else if (provider === 'custom') {
            url = customEndpoint;
            headers = {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            };
            body = {
                model: model,
                messages: messages,
                stream: !shouldDisableStreaming
            };
            // Only include temperature/max_tokens if not using provider defaults
            if (!useProviderDefaults) {
                body.temperature = temp;
                body.max_tokens = maxTok;
            }
        }

        if (!url) throw new Error('Configure a generation endpoint in AI Settings');
        const endpoint = new URL(url);
        if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
            throw new Error('Use an HTTP or HTTPS endpoint without credentials in the URL');
        }
        const response = await fetch(url, {
            method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error'
        });
        return readResponse(response, provider, onToken, signal);
    }

    function responseParts(data, provider) {
        if (provider === 'local') return { text: data.content, done: data.stop === true };
        if (provider === 'anthropic') {
            const blocks = data.content || (data.content_block ? [data.content_block] : []);
            return {
                text: data.delta?.type === 'text_delta' ? data.delta.text :
                    blocks.filter(block => block.type === 'text').map(block => block.text).join(''),
                finishReason: data.stop_reason || data.delta?.stop_reason,
                done: data.type === 'message_stop'
            };
        }
        if (provider === 'google') {
            const candidate = data.candidates?.[0];
            return {
                text: candidate?.content?.parts?.filter(part => !part.thought).map(part => part.text || '').join(''),
                finishReason: candidate?.finishReason
            };
        }
        const choice = data.choices?.[0];
        return { text: choice?.delta?.content ?? choice?.message?.content, finishReason: choice?.finish_reason };
    }

    async function readResponse(response, provider, onToken, signal) {
        if (!response.ok) throw new Error(`Generation server returned HTTP ${response.status}`);
        let hasProse = false;
        let finishReason = null;
        let thought = false;
        let remainder = '';

        function emit(text) {
            if (!text) return;
            signal?.throwIfAborted();
            hasProse ||= !!text.trim();
            onToken(text);
        }

        // Some OpenAI-compatible and local models embed thinking tags in text.
        // Keep partial tags across transport chunks so they cannot leak into prose.
        function filterText(text) {
            remainder += text;
            while (remainder) {
                const tag = thought ? '</think>' : '<think>';
                const index = remainder.indexOf(tag);
                if (index !== -1) {
                    if (!thought) emit(remainder.slice(0, index));
                    remainder = remainder.slice(index + tag.length);
                    thought = !thought;
                    continue;
                }
                let keep = Math.min(remainder.length, tag.length - 1);
                while (keep && !tag.startsWith(remainder.slice(-keep))) keep--;
                if (!thought) emit(remainder.slice(0, remainder.length - keep));
                remainder = keep ? remainder.slice(-keep) : '';
                break;
            }
        }

        function consume(data) {
            signal?.throwIfAborted();
            if (data.error || data.type === 'error') throw new Error('Generation server reported an error');
            const parts = responseParts(data, provider);
            if (typeof parts.text === 'string') filterText(parts.text);
            finishReason = parts.finishReason || finishReason;
            return parts.done;
        }

        if (response.headers.get('content-type')?.includes('application/json')) {
            const data = await response.json();
            for (const item of Array.isArray(data) ? data : [data]) consume(item);
        } else {
            for await (const event of streamEvents(response.body)) {
                if (event === '[DONE]' || consume(JSON.parse(event))) break;
            }
        }

        if (!thought) emit(remainder);
        signal?.throwIfAborted();
        if (!hasProse) throw new Error('The model returned no prose. Check the model or increase Max Length.');
        return { finishReason };
    }

    async function* streamEvents(body) {
        if (!body) throw new Error('Generation response has no body');
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let event = [];
        try {
            while (true) {
                const { done, value } = await reader.read();
                buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
                const lines = buffer.split(/\r?\n/);
                buffer = done ? '' : lines.pop();
                for (const line of lines) {
                    if (!line) {
                        if (event.length) yield event.join('\n');
                        event = [];
                    } else if (line.startsWith('data:')) {
                        const data = line.slice(5).trimStart();
                        // Older local servers can send one JSON payload per line.
                        if (event.length && (event[0] === '[DONE]' || event[0].endsWith('}'))) {
                            let complete = event[0] === '[DONE]';
                            try { JSON.parse(event.join('\n')); complete = true; } catch { /* Partial event */ }
                            if (complete) {
                                yield event.join('\n');
                                event = [];
                            }
                        }
                        event.push(data);
                    } else if (/^[{\[]/.test(line.trim())) {
                        yield line.trim();
                    }
                }
                if (done) {
                    if (event.length) yield event.join('\n');
                    break;
                }
            }
        } finally {
            try { await reader.cancel(); } catch { /* Stream may already be closed or aborted */ }
            reader.releaseLock();
        }
    }

    /**
     * Load prompt history for current project
     * @param {Object} app - Alpine app instance
     */
    async function loadPromptHistory(app) {
        if (!app.currentProject) {
            app.promptHistoryList = [];
            return;
        }
        try {
            const history = await db.promptHistory
                .where('projectId')
                .equals(app.currentProject.id)
                .reverse()
                .sortBy('timestamp');
            app.promptHistoryList = history;
        } catch (e) {
            console.error('Failed to load prompt history:', e);
            app.promptHistoryList = [];
        }
    }

    const active = new WeakMap();

    async function buildBeatPrompt(app, beat, content, preview = false) {
        const [prose, panel, entries, summaries] = await Promise.all([
            app.resolveProsePromptInfo(), app.buildContextFromPanel(),
            app.resolveCompendiumEntriesFromBeat(beat), app.resolveSceneSummariesFromBeat(beat)
        ]);
        const compendium = new Map([...panel.compendiumEntries, ...entries].map(entry => [entry.id, entry]));
        // Explicit full-scene context takes precedence over a mention's summary.
        const scenes = new Map([...summaries, ...panel.sceneSummaries].map(scene => [scene.id, scene]));
        return buildPrompt(beat, content, {
            povCharacter: app.povCharacter, pov: app.pov, tense: app.tense,
            prosePrompt: prose?.text, systemPrompt: prose?.systemText, preview,
            compendiumEntries: [...compendium.values()], sceneSummaries: [...scenes.values()]
        });
    }

    function clearResult(app) {
        app.generationResult = null;
        app.showGeneratedHighlight = false;
    }

    function cancel(app) {
        active.get(app.instanceKey || app)?.abort();
    }

    function leaveScene(app) {
        cancel(app);
        if (app.showRewriteModal) window.Editor.discardRewrite(app);
        clearResult(app);
        app.generationError = '';
        app.generationPreview = '';
    }

    function resultMatches(app, result) {
        return result && result.sceneId === app.currentScene?.id &&
            result.projectId === app.currentProject?.id &&
            app.currentScene.content.startsWith(result.prefix + result.text);
    }

    async function retry(app) {
        const result = app.generationResult;
        if (!resultMatches(app, result)) {
            alert('The generated passage changed. Edit it directly to keep your revisions safe.');
            return;
        }
        return generateFromBeat(app, result);
    }

    async function discard(app) {
        if (app.isGenerating) return;
        const result = app.generationResult;
        if (!resultMatches(app, result)) {
            alert('The generated passage changed. Edit it directly to keep your revisions safe.');
            return;
        }
        app.currentScene.content = result.prefix +
            app.currentScene.content.slice(result.prefix.length + result.text.length);
        clearResult(app);
        return app.saveScene();
    }

    async function generateFromBeat(app, previous = null) {
        const beat = previous?.beat || app.beatInput;
        const scene = app.currentScene;
        const projectId = app.currentProject?.id;
        if (!beat?.trim() || !scene || !projectId || app.aiStatus !== 'ready' || app.isGenerating || (!previous && app.generationResult)) return;
        const original = scene.content || '';
        const prefix = previous?.prefix ?? original;
        const suffix = previous ? original.slice(prefix.length + previous.text.length) : '';
        const controller = new AbortController();
        const { signal } = controller;
        const stillHere = () => app.currentScene === scene && app.currentProject?.id === projectId;
        active.set(app.instanceKey || app, controller);
        app.isGenerating = true;
        app.generationPreview = '';
        app.generationError = '';
        try {
            const prompt = previous?.prompt || await buildBeatPrompt(app, beat, prefix);
            signal.throwIfAborted();
            if (!stillHere()) return;

            let text = '';
            await window.Generation.streamGeneration(prompt, token => {
                signal.throwIfAborted();
                if (!stillHere()) {
                    controller.abort();
                    signal.throwIfAborted();
                }
                text += token;
                app.generationPreview = text;
            }, app, { signal });
            signal.throwIfAborted();
            if (!stillHere()) return;
            if (!text.trim()) throw new Error('The model returned no prose.');
            if (scene.content !== original) throw new Error('The scene changed during generation. Your edits have been kept.');

            scene.content = prefix + text + suffix;
            app.generationResult = { sceneId: scene.id, projectId, prefix, text, beat, prompt };
            const result = app.generationResult;
            app.$nextTick(() => {
                if (!stillHere() || app.generationResult !== result) return;
                const editor = document.querySelector('.editor-textarea');
                editor?.setSelectionRange(prefix.length, prefix.length + text.length);
            });
            setTimeout(() => {
                if (app.generationResult === result) app.showGeneratedHighlight = false;
            }, 5000);
            app.showGeneratedHighlight = true;
            if (!previous && app.beatInput === beat) app.beatInput = '';
            await app.saveScene();
            if (!stillHere()) return;

            try {
                await db.promptHistory.add({
                    id: Date.now().toString() + '-' + Math.random().toString(36).slice(2, 9),
                    projectId, sceneId: scene.id, timestamp: new Date(), beat, prompt: prompt.asString()
                });
            } catch (error) {
                console.warn('Failed to save prompt history:', error);
            }
        } catch (error) {
            if (!signal.aborted && stillHere()) app.generationError = error.message || 'Generation failed';
        } finally {
            active.delete(app.instanceKey || app);
            app.isGenerating = false;
            app.generationPreview = '';
        }
    }

    window.Generation = {
        buildPrompt, buildBeatPrompt, streamGeneration, loadPromptHistory, generateFromBeat,
        clearResult, cancel, leaveScene, retry, discard
    };
})();
