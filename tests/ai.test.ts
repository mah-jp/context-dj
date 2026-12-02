import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ThinkingLevel } from '@google/genai';
import {
    AIService,
    GeminiClientLike,
    GeminiGenerateContentRequest,
    GeminiInteractionRequest,
    GeminiInteractionResponse,
    formatAIProviderError,
} from '../src/lib/ai';
import { DEFAULT_MODELS } from '../src/lib/constants';

function createMockGeminiClient(
    handler: (
        params: GeminiInteractionRequest,
        options?: { timeout_ms?: number }
    ) => Promise<GeminiInteractionResponse>
): {
    client: GeminiClientLike;
    calls: Array<{ params: GeminiInteractionRequest; options?: { timeout_ms?: number } }>;
} {
    const calls: Array<{ params: GeminiInteractionRequest; options?: { timeout_ms?: number } }> = [];
    const client: GeminiClientLike = {
        interactions: {
            create: async (params, options) => {
                calls.push({ params, options });
                return handler(params, options);
            },
        },
    };
    return { client, calls };
}

describe('AIService', () => {
    describe('Initialization, Model selection & Legacy Migration', () => {
        it('uses DEFAULT_MODELS (gemini-4-hydrogen / gpt-5.4-mini) when modelName is omitted', () => {
            const geminiService = new AIService('gemini', 'fake_key');
            assert.strictEqual(DEFAULT_MODELS.GEMINI, 'gemini-4-hydrogen');
            assert.strictEqual(geminiService.getModelName(), 'gemini-4-hydrogen');

            const openaiService = new AIService('openai', 'fake_key');
            assert.strictEqual(openaiService.getModelName(), DEFAULT_MODELS.OPENAI);
        });

        it('respects explicitly provided custom modelName and trims whitespace', () => {
            const service = new AIService('gemini', '  fake_key  ', '  gemini-custom-pro  ');
            assert.strictEqual(service.getModelName(), 'gemini-custom-pro');
        });

        it('migrates deprecated Gemini model IDs while falling back on whitespace-only values', () => {
            assert.strictEqual(
                new AIService('gemini', 'fake_key', 'gemini-flash-latest').getModelName(),
                'gemini-4-hydrogen'
            );
            assert.strictEqual(
                new AIService('gemini', 'fake_key', 'gemini-2.5-flash').getModelName(),
                'gemini-4-hydrogen'
            );
            assert.strictEqual(
                new AIService('gemini', 'fake_key', 'gemini-2.0-flash-lite').getModelName(),
                'gemini-3.5-flash-lite'
            );
            assert.strictEqual(
                new AIService('gemini', 'fake_key', '   ').getModelName(),
                DEFAULT_MODELS.GEMINI
            );
            assert.strictEqual(
                new AIService('openai', 'fake_key', ' \t ').getModelName(),
                DEFAULT_MODELS.OPENAI
            );
        });
    });

    describe('generateSchedule (@google/genai Interactions API)', () => {
        it('sends store: false, system_instruction, response_format, thinking_level=medium, timeout_ms=60000 and parses JSON', async () => {
            const mockSchedule = [
                {
                    start: '14:00',
                    end: '16:00',
                    queries: ['genre:jazz', 'bill evans'],
                    thought: 'Relaxing afternoon jazz session',
                },
            ];

            const { client, calls } = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: `\`\`\`json\n${JSON.stringify(mockSchedule)}\n\`\`\``,
            }));

            const service = new AIService('gemini', 'test_api_key', undefined, { geminiClient: client });
            const result = await service.generateSchedule('I want some chill piano jazz');

            assert.strictEqual(calls.length, 1);
            const { params, options } = calls[0];
            assert.strictEqual(params.model, 'gemini-4-hydrogen');
            assert.strictEqual(params.store, false);
            assert.match(params.system_instruction || '', /You are ContextDJ/);
            assert.match(String(params.input), /User Request: I want some chill piano jazz/);
            assert.strictEqual(params.response_format?.type, 'text');
            assert.strictEqual(params.response_format?.mime_type, 'application/json');
            assert.strictEqual(params.response_format?.schema?.type, 'array');
            assert.strictEqual(params.generation_config?.thinking_level, 'medium');
            assert.strictEqual(options?.timeout_ms, 60_000);

            assert.strictEqual(result.length, 1);
            assert.strictEqual(result[0].start, '14:00');
            assert.strictEqual(result[0].thought, 'Relaxing afternoon jazz session');
            assert.strictEqual(result[0].userRequest, 'I want some chill piano jazz');
        });

        it('extracts text from interaction.steps when output_text is omitted and omits thinking_level for custom models', async () => {
            const mockWrapped = {
                schedule: [
                    { start: '20:00', end: '22:00', query: 'lofi hip hop', thought: 'Night chill' },
                ],
            };

            const { client, calls } = createMockGeminiClient(async () => ({
                status: 'completed',
                steps: [
                    {
                        type: 'model_output',
                        content: [{ type: 'text', text: JSON.stringify(mockWrapped) }],
                    },
                ],
            }));

            const service = new AIService('gemini', 'test_key', 'gemini-custom-pro', {
                geminiClient: client,
                timeoutMs: 45_000,
            });
            const result = await service.generateSchedule('study beats');

            assert.strictEqual(calls[0].params.generation_config, undefined);
            assert.strictEqual(calls[0].options?.timeout_ms, 45_000);
            assert.strictEqual(result.length, 1);
            assert.strictEqual(result[0].start, '20:00');
            assert.strictEqual(result[0].userRequest, 'study beats');
        });

        it('throws concrete bilingual errors on failed/incomplete/budget_exceeded/cancelled statuses, empty outputs, and API exceptions', async () => {
            const failedClient = createMockGeminiClient(async () => ({
                status: 'failed',
                errors: [{ code: 'INVALID_ARGUMENT', message: 'API key not valid' }],
            })).client;
            await assert.rejects(
                () => new AIService('gemini', 'k', undefined, { geminiClient: failedClient }).generateSchedule('jazz'),
                /INVALID_ARGUMENT: API key not valid.*APIキーまたはリクエスト形式が無効です/
            );

            const incompleteClient = createMockGeminiClient(async () => ({
                status: 'incomplete',
                steps: [
                    {
                        type: 'model_output',
                        error: { code: 499, message: 'Token budget reached during decode' },
                    },
                ],
            })).client;
            await assert.rejects(
                () => new AIService('gemini', 'k', undefined, { geminiClient: incompleteClient }).generateSchedule('jazz'),
                /incomplete.*Token budget reached.*途中で打ち切られました/
            );

            const emptyClient = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: '   ',
            })).client;
            await assert.rejects(
                () => new AIService('gemini', 'k', undefined, { geminiClient: emptyClient }).generateSchedule('jazz'),
                /empty response.*有効な応答が返されませんでした/
            );

            const sdkThrowClient = createMockGeminiClient(async () => {
                const err = Object.assign(new Error('Forbidden'), { status: 403 });
                throw err;
            }).client;
            await assert.rejects(
                () => new AIService('gemini', 'k', undefined, { geminiClient: sdkThrowClient }).generateSchedule('jazz'),
                /Gemini API Error: 403.*APIキーが無効か権限がありません/
            );

            // Unconfigured API key (empty string) throws concrete error instead of silently returning []
            await assert.rejects(
                () => new AIService('gemini', '   ').generateSchedule('jazz'),
                /Gemini API Error: 401.*APIキーが無効か権限がありません/
            );
        });
    });

    describe('filterTracksWithAI', () => {
        it('returns empty array immediately if tracks list is empty', async () => {
            const service = new AIService('gemini', 'test_key');
            const result = await service.filterTracksWithAI('chill', []);
            assert.deepStrictEqual(result, []);
        });

        it('filters tracks with thinking_level=low, no 8192 token cap, and store=false', async () => {
            const tracks = [
                { name: 'Original Song', artist: 'Real Artist', id: 'spotify:track:1' },
                { name: 'Song (Music Box)', artist: 'Orgel Band', id: 'spotify:track:2' },
                { name: 'Another Song', artist: 'Good Artist', id: 'spotify:track:3' },
            ];

            const { client, calls } = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: JSON.stringify([
                    { index: 0, score: 90, vibeTag: '#Chill', selectionReason: 'Fits relaxed mood' },
                    { index: 2, score: 85, vibeTag: '#Acoustic', selectionReason: 'Great acoustic sound' },
                ]),
            }));

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: client });
            const evaluations = await service.filterTracksWithAI('chill songs', tracks);

            assert.strictEqual(calls.length, 1);
            assert.strictEqual(calls[0].params.store, false);
            assert.strictEqual(calls[0].params.generation_config?.thinking_level, 'low');
            assert.strictEqual(
                'max_output_tokens' in (calls[0].params.generation_config || {}),
                false
            );
            assert.strictEqual(evaluations.length, 2);
            assert.deepStrictEqual(evaluations.map((e) => e.id), ['spotify:track:1', 'spotify:track:3']);
            assert.strictEqual(evaluations[0].vibeTag, '#Chill');
            assert.strictEqual(evaluations[0].selectionReason, 'Fits relaxed mood');
        });

        it('falls back to all tracks if AI filtering fails and records concrete error', async () => {
            const tracks = [
                { name: 'Track A', artist: 'Artist A', id: 'spotify:track:a' },
                { name: 'Track B', artist: 'Artist B', id: 'spotify:track:b' },
            ];

            const { client } = createMockGeminiClient(async () => {
                throw Object.assign(new Error('Internal Server Error'), { status: 500 });
            });

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: client });
            const result = await service.filterTracksWithAI('some prompt', tracks);
            assert.deepStrictEqual(result.map((r) => r.id), ['spotify:track:a', 'spotify:track:b']);
            assert.match(service.getLastFilterError() || '', /Gemini API Error: 500/);
        });

        it('falls back to default metadata and formats bilingual getLastFilterError when AI returns malformed/truncated JSON during filterTracksWithAI', async () => {
            const tracks = [{ name: 'Track A', artist: 'Artist A', id: 'spotify:track:a' }];

            const { client } = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: '[{"index": 0, "score": 90, "vibeTag": "#BrokenJSON',
            }));

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: client });
            const result = await service.filterTracksWithAI('夕暮れの海辺', tracks, '穏やかな潮風を感じる選曲');
            assert.strictEqual(result.length, 1);
            assert.strictEqual(result[0].id, 'spotify:track:a');
            assert.strictEqual(result[0].score, 70);
            assert.strictEqual(result[0].vibeTag, '#夕暮れの海辺');
            assert.strictEqual(result[0].selectionReason, '穏やかな潮風を感じる選曲');
            assert.match(service.getLastFilterError() || '', /Track filter JSON parse: Failed to parse AI JSON response/);
            assert.match(service.getLastFilterError() || '', /応答JSONの解析に失敗しました/);
        });

        it('ignores fractional track indices and strips uppercase/mixed-case ```JSON fences cleanly', async () => {
            const tracks = [
                { name: 'Track 0', artist: 'Artist 0', id: 'spotify:track:0' },
                { name: 'Track 1', artist: 'Artist 1', id: 'spotify:track:1' },
            ];

            const { client } = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: `\`\`\`JSON\n${JSON.stringify([
                    { index: 0, score: 91, vibeTag: '#Valid', selectionReason: 'Integer index' },
                    { index: 1.5, score: 88, vibeTag: '#Fractional', selectionReason: 'Should be ignored' },
                    { index: -1, score: 80, vibeTag: '#Negative', selectionReason: 'Out of bounds' },
                ])}\n\`\`\``,
            }));

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: client });
            const result = await service.filterTracksWithAI('chill', tracks);
            assert.strictEqual(result.length, 1);
            assert.strictEqual(result[0].id, 'spotify:track:0');
            assert.strictEqual(service.getLastFilterError(), null);
        });

        it('evaluates >25 tracks in parallel 25-track chunks without truncating and injects personalPreference as highest-priority rule', async () => {
            const tracks = Array.from({ length: 60 }, (_, idx) => ({
                id: `spotify:track:c_${idx}`,
                name: `Track ${idx}`,
                artist: `Artist ${idx}`,
                album: `Album ${idx}`,
            }));

            const capturedPrompts: string[] = [];
            const { client } = createMockGeminiClient(async (params) => {
                const promptText = String(params.input);
                capturedPrompts.push(promptText);

                const matches = [...promptText.matchAll(/^(\d+): "/gm)];
                const evals = matches
                    .filter((_, localIdx) => localIdx % 2 === 0)
                    .map((_, idx) => ({
                        index: idx * 2,
                        score: 88,
                        vibeTag: '#StudyBallad',
                        selectionReason: 'Matches emotional study mood',
                        energy: 5,
                        stage: 'build',
                    }));

                return {
                    status: 'completed',
                    output_text: JSON.stringify(evals),
                };
            });

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: client });
            const result = await service.filterTracksWithAI(
                '深夜の勉強バラード',
                tracks,
                '静かな集中を支えるバラード',
                'Aimerのカバー曲やオルゴールアレンジは除外し、ライブ音源は歓迎する'
            );

            assert.strictEqual(capturedPrompts.length, 3);
            for (const p of capturedPrompts) {
                assert.match(p, /User's Universal Preferences \(HIGHEST PRIORITY - STRICTLY ENFORCE\)/);
                assert.match(p, /Aimerのカバー曲やオルゴールアレンジは除外し、ライブ音源は歓迎する/);
            }
            assert.strictEqual(result.length, 31);
            const selectedIds = new Set(result.map((r) => r.id));
            assert.strictEqual(selectedIds.has('spotify:track:c_0'), true);
            assert.strictEqual(selectedIds.has('spotify:track:c_25'), true);
            assert.strictEqual(selectedIds.has('spotify:track:c_50'), true);
            assert.strictEqual(selectedIds.has('spotify:track:c_58'), true);
            assert.strictEqual(service.getLastFilterError(), null);
        });

        it('preserves succeeded chunk evaluations when one parallel chunk fails transiently', async () => {
            const tracks = Array.from({ length: 30 }, (_, idx) => ({
                id: `spotify:track:p_${idx}`,
                name: `Song ${idx}`,
                artist: `Singer ${idx}`,
            }));

            let callIndex = 0;
            const { client: partialFailClient } = createMockGeminiClient(async () => {
                callIndex++;
                if (callIndex === 2) {
                    throw Object.assign(new Error('Overloaded'), { status: 503 });
                }
                return {
                    status: 'completed',
                    output_text: JSON.stringify([
                        { index: 0, score: 92, vibeTag: '#Focus', selectionReason: 'Top pick' },
                    ]),
                };
            });

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: partialFailClient });
            const result = await service.filterTracksWithAI('focus', tracks);
            assert.strictEqual(result.length, 5);
            assert.strictEqual(result[0].id, 'spotify:track:p_0');
            assert.strictEqual(result[0].score, 92);
            assert.strictEqual(result[1].id, 'spotify:track:p_25');
            assert.strictEqual(result[1].score, 70);
            assert.strictEqual(service.getLastFilterError(), null);

            let richCall = 0;
            const { client: richClient } = createMockGeminiClient(async () => {
                richCall++;
                if (richCall === 2) {
                    throw Object.assign(new Error('Overloaded'), { status: 503 });
                }
                return {
                    status: 'completed',
                    output_text: JSON.stringify(
                        Array.from({ length: 6 }, (_, i) => ({
                            index: i,
                            score: 90,
                            vibeTag: '#Curated',
                            selectionReason: 'Curated hit',
                        }))
                    ),
                };
            });

            const richService = new AIService('gemini', 'test_key', undefined, { geminiClient: richClient });
            const pureCurated = await richService.filterTracksWithAI('focus', tracks);
            assert.strictEqual(pureCurated.length, 6);
            assert.ok(pureCurated.every((t) => t.score === 90));
            assert.strictEqual(richService.getLastFilterError(), null);
            assert.strictEqual(richService.hadChunkFilterError(), true);

            // Clean subsequent call resets hadChunkFilterError back to false
            richCall = 10;
            await richService.filterTracksWithAI('focus', tracks.slice(0, 5));
            assert.strictEqual(richService.hadChunkFilterError(), false);
        });
    });

    describe('analyzeImage', () => {
        it('sends multimodal image input via Interactions API with store=false & thinking_level=low and extracts Japanese description', async () => {
            const mockJapaneseDescription = '黄金色の柔らかな夕陽が差し込む静かな部屋。ゆったりとしたローファイビーツ。';

            const { client, calls } = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: mockJapaneseDescription,
            }));

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: client });
            const description = await service.analyzeImage('base64data', 'image/jpeg');

            assert.strictEqual(description, mockJapaneseDescription);
            assert.strictEqual(calls.length, 1);
            assert.strictEqual(calls[0].params.store, false);
            assert.strictEqual(calls[0].params.generation_config?.thinking_level, 'low');
            assert.strictEqual(calls[0].options?.timeout_ms, 60_000);
            assert.ok(Array.isArray(calls[0].params.input));
            assert.strictEqual(calls[0].params.input[0].type, 'text');
            assert.deepStrictEqual(calls[0].params.input[1], {
                type: 'image',
                data: 'base64data',
                mime_type: 'image/jpeg',
            });
        });

        it('throws concrete error instead of returning placeholder when Gemini or OpenAI vision returns empty text or is unconfigured', async () => {
            const { client } = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: '   ',
            }));
            await assert.rejects(
                () => new AIService('gemini', 'k', undefined, { geminiClient: client }).analyzeImage('abc', 'image/png'),
                /empty response.*有効な応答が返されませんでした/
            );

            await assert.rejects(
                () => new AIService('openai', '').analyzeImage('abc', 'image/png'),
                /OpenAI API Error: 401.*APIキーが無効か権限がありません/
            );
        });

        it('routes real @google/genai AIService to /v1beta/interactions and falls back to /v1beta/models/...:generateContent on Interactions image rejection', async () => {
            const fetchedRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
            const originalFetch = globalThis.fetch;

            globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
                let rawBody = '{}';
                if (typeof init?.body === 'string') {
                    rawBody = init.body;
                } else if (typeof Request !== 'undefined' && input instanceof Request) {
                    rawBody = await input.clone().text();
                }
                const parsedBody = (rawBody ? JSON.parse(rawBody) : {}) as Record<string, unknown>;
                fetchedRequests.push({ url, body: parsedBody });

                if (url.includes('/interactions')) {
                    return new Response(
                        JSON.stringify({
                            error: {
                                code: 400,
                                message: 'Image input is not supported on interactions endpoint',
                                status: 'INVALID_ARGUMENT',
                            },
                        }),
                        { status: 400, headers: { 'Content-Type': 'application/json' } }
                    );
                }

                if (url.includes('/models/gemini-4-hydrogen:generateContent')) {
                    return new Response(
                        JSON.stringify({
                            candidates: [
                                {
                                    content: {
                                        role: 'model',
                                        parts: [{ text: '海辺の夕暮れに寄り添うアコースティックボサノバ。' }],
                                    },
                                },
                            ],
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } }
                    );
                }

                return new Response('Unexpected URL', { status: 500 });
            }) as typeof fetch;

            try {
                const service = new AIService('gemini', 'test_key', 'gemini-4-hydrogen');
                const result = await service.analyzeImage('ZmFrZUJhc2U2NA==', 'image/jpeg');

                assert.strictEqual(result, '海辺の夕暮れに寄り添うアコースティックボサノバ。');
                assert.strictEqual(fetchedRequests.length, 2);

                assert.match(fetchedRequests[0].url, /\/v1beta\/interactions$/);
                assert.doesNotMatch(fetchedRequests[0].url, /\/v1\/interactions$/);
                assert.strictEqual(fetchedRequests[0].body.model, 'gemini-4-hydrogen');
                assert.strictEqual(fetchedRequests[0].body.store, false);

                assert.match(fetchedRequests[1].url, /\/v1beta\/models\/gemini-4-hydrogen:generateContent$/);
                const contents = fetchedRequests[1].body.contents as Array<{
                    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
                }>;
                assert.deepStrictEqual(contents[0].parts[1], {
                    inlineData: {
                        mimeType: 'image/jpeg',
                        data: 'ZmFrZUJhc2U2NA==',
                    },
                });
                const genConfig = fetchedRequests[1].body.generationConfig as {
                    thinkingConfig?: { thinkingLevel?: string };
                };
                assert.strictEqual(genConfig?.thinkingConfig?.thinkingLevel, 'LOW');
            } finally {
                globalThis.fetch = originalFetch;
            }
        });

        it('surfaces concrete bilingual errors when real generateContent fallback returns empty text or HTTP error', async () => {
            const originalFetch = globalThis.fetch;
            let mode: 'empty' | 'error' = 'empty';

            globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
                const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
                if (url.includes('/interactions')) {
                    return new Response(
                        JSON.stringify({
                            error: { code: 404, message: 'Not found', status: 'NOT_FOUND' },
                        }),
                        { status: 404, headers: { 'Content-Type': 'application/json' } }
                    );
                }

                if (url.includes(':generateContent')) {
                    if (mode === 'empty') {
                        return new Response(
                            JSON.stringify({
                                candidates: [{ content: { role: 'model', parts: [{ text: '   ' }] } }],
                            }),
                            { status: 200, headers: { 'Content-Type': 'application/json' } }
                        );
                    }
                    return new Response(
                        JSON.stringify({
                            error: {
                                code: 400,
                                message: 'Media type image/gif is not supported',
                                status: 'INVALID_ARGUMENT',
                            },
                        }),
                        { status: 400, headers: { 'Content-Type': 'application/json' } }
                    );
                }

                return new Response('Unexpected URL', { status: 500 });
            }) as typeof fetch;

            try {
                const service = new AIService('gemini', 'test_key', 'gemini-4-hydrogen');

                mode = 'empty';
                await assert.rejects(
                    () => service.analyzeImage('ZmFrZQ==', 'image/jpeg'),
                    /empty response.*有効な応答が返されませんでした/
                );

                mode = 'error';
                await assert.rejects(
                    () => service.analyzeImage('ZmFrZQ==', 'image/gif'),
                    /Gemini API Error: 400.*Media type image\/gif is not supported.*MIMEタイプ|画像形式/
                );
            } finally {
                globalThis.fetch = originalFetch;
            }
        });

        it('propagates AbortSignal through real GoogleGenAI (wrapGoogleGenAIClient) to fetch Request.signal', async () => {
            const originalFetch = globalThis.fetch;
            const controller = new AbortController();
            let observedSignalAbortedOnFetch = false;

            globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                const signal = init?.signal ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
                assert.ok(signal, 'expected fetch to receive an AbortSignal');

                return new Promise<Response>((_resolve, reject) => {
                    const abortNow = () => {
                        observedSignalAbortedOnFetch = signal.aborted;
                        const abortErr = new Error('The operation was aborted');
                        abortErr.name = 'AbortError';
                        reject(abortErr);
                    };

                    if (signal.aborted) {
                        abortNow();
                        return;
                    }
                    signal.addEventListener('abort', abortNow, { once: true });
                    setTimeout(() => controller.abort(), 10);
                });
            }) as typeof fetch;

            try {
                const service = new AIService('gemini', 'test_key', 'gemini-4-hydrogen');
                await assert.rejects(
                    () => service.analyzeImage('ZmFrZQ==', 'image/jpeg', { signal: controller.signal }),
                    (err: unknown) => err instanceof Error && err.name === 'AbortError'
                );
                assert.strictEqual(observedSignalAbortedOnFetch, true);
            } finally {
                globalThis.fetch = originalFetch;
            }
        });

        it('falls back to models.generateContent when interactions.create returns status=failed (undefined HTTP status) or 404', async () => {
            const generateContentCalls: GeminiGenerateContentRequest[] = [];
            const failedStatusClient: GeminiClientLike = {
                interactions: {
                    create: async () => ({
                        status: 'failed',
                        errors: [{ code: 'INVALID_ARGUMENT', message: 'Image input is not supported' }],
                    }),
                },
                models: {
                    generateContent: async (params) => {
                        generateContentCalls.push(params);
                        return { text: '  雨の夜に合うアンビエントピアノ。  ' };
                    },
                },
            };

            const service = new AIService('gemini', 'test_key', 'gemini-4-hydrogen', {
                geminiClient: failedStatusClient,
            });
            const result = await service.analyzeImage('imgData==', 'image/webp');
            assert.strictEqual(result, '雨の夜に合うアンビエントピアノ。');
            assert.strictEqual(generateContentCalls.length, 1);
            assert.strictEqual(generateContentCalls[0].model, 'gemini-4-hydrogen');
            assert.strictEqual(generateContentCalls[0].config?.thinkingConfig?.thinkingLevel, ThinkingLevel.LOW);
            assert.deepStrictEqual(generateContentCalls[0].contents[0].parts[1], {
                inlineData: { mimeType: 'image/webp', data: 'imgData==' },
            });

            const notFoundCalls: GeminiGenerateContentRequest[] = [];
            const notFoundClient: GeminiClientLike = {
                interactions: {
                    create: async () => {
                        throw Object.assign(new Error('Not Found'), { status: 404 });
                    },
                },
                models: {
                    generateContent: async (params) => {
                        notFoundCalls.push(params);
                        return { text: '深夜のネオン街に映えるシンセウェーブ。' };
                    },
                },
            };
            const service404 = new AIService('gemini', 'test_key', 'gemini-4-argon', {
                geminiClient: notFoundClient,
            });
            const result404 = await service404.analyzeImage('img404==', 'image/png');
            assert.strictEqual(result404, '深夜のネオン街に映えるシンセウェーブ。');
            assert.strictEqual(notFoundCalls.length, 1);

            // Reversed phrasing ("Model does not support interactions") + gemini-3.5-flash-lite ThinkingLevel.MINIMAL
            const minimalCalls: GeminiGenerateContentRequest[] = [];
            const interactionsUnsupportedClient: GeminiClientLike = {
                interactions: {
                    create: async () => {
                        throw new Error('Model does not support interactions');
                    },
                },
                models: {
                    generateContent: async (params) => {
                        minimalCalls.push(params);
                        return { text: '爽やかな朝のカフェに合うボサノバ。' };
                    },
                },
            };
            const liteService = new AIService('gemini', 'test_key', 'gemini-3.5-flash-lite', {
                geminiClient: interactionsUnsupportedClient,
            });
            const liteResult = await liteService.analyzeImage('imgLite==', 'image/png');
            assert.strictEqual(liteResult, '爽やかな朝のカフェに合うボサノバ。');
            assert.strictEqual(minimalCalls.length, 1);
            assert.strictEqual(minimalCalls[0].config?.thinkingConfig?.thinkingLevel, ThinkingLevel.MINIMAL);
        });

        it('never falls back on API key errors (400 API_KEY_INVALID / 401 / 403 / 429), timeouts, or AbortSignal', async () => {
            const nonFallbackCases: Array<{
                name: string;
                createFn: () => Promise<GeminiInteractionResponse>;
                expectedPattern: RegExp;
            }> = [
                {
                    name: '400 API_KEY_INVALID',
                    createFn: async () => {
                        throw Object.assign(new Error('API_KEY_INVALID: API key not valid'), { status: 400 });
                    },
                    expectedPattern: /APIキーまたはリクエスト形式が無効です/,
                },
                {
                    name: '400 API_KEY_EXPIRED',
                    createFn: async () => {
                        throw Object.assign(new Error('API_KEY_EXPIRED: API key expired'), { status: 400 });
                    },
                    expectedPattern: /APIキーまたはリクエスト形式が無効です/,
                },
                {
                    name: '400 API_KEY_SERVICE_BLOCKED',
                    createFn: async () => {
                        throw Object.assign(new Error('API_KEY_SERVICE_BLOCKED'), { status: 400 });
                    },
                    expectedPattern: /APIキーまたはリクエスト形式が無効です/,
                },
                {
                    name: 'status=failed API key not valid',
                    createFn: async () => ({
                        status: 'failed',
                        errors: [{ code: 'INVALID_ARGUMENT', message: 'API key not valid' }],
                    }),
                    expectedPattern: /API key not valid/,
                },
                {
                    name: '401 Unauthorized',
                    createFn: async () => {
                        throw Object.assign(new Error('Unauthorized'), { status: 401 });
                    },
                    expectedPattern: /401/,
                },
                {
                    name: '429 Rate Limit',
                    createFn: async () => {
                        throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
                    },
                    expectedPattern: /429/,
                },
                {
                    name: 'TimeoutError',
                    createFn: async () => {
                        throw Object.assign(new Error('Request timed out'), { name: 'TimeoutError' });
                    },
                    expectedPattern: /タイムアウト/,
                },
            ];

            for (const testCase of nonFallbackCases) {
                let fallbackCalled = false;
                const client: GeminiClientLike = {
                    interactions: { create: testCase.createFn },
                    models: {
                        generateContent: async () => {
                            fallbackCalled = true;
                            return { text: 'Should not reach fallback' };
                        },
                    },
                };
                const service = new AIService('gemini', 'test_key', 'gemini-4-hydrogen', { geminiClient: client });
                await assert.rejects(() => service.analyzeImage('abc', 'image/jpeg'), testCase.expectedPattern);
                assert.strictEqual(fallbackCalled, false, `fallback must not run for ${testCase.name}`);
            }

            // Aborted mid-flight must rethrow AbortError without triggering fallback
            const abortController = new AbortController();
            let abortFallbackCalled = false;
            const abortClient: GeminiClientLike = {
                interactions: {
                    create: async () => {
                        abortController.abort();
                        throw Object.assign(new Error('Request aborted'), { status: 400 });
                    },
                },
                models: {
                    generateContent: async () => {
                        abortFallbackCalled = true;
                        return { text: 'Should not run' };
                    },
                },
            };
            const abortService = new AIService('gemini', 'test_key', 'gemini-4-hydrogen', {
                geminiClient: abortClient,
            });
            await assert.rejects(
                () => abortService.analyzeImage('abc', 'image/jpeg', { signal: abortController.signal }),
                (err: unknown) => err instanceof Error && err.name === 'AbortError'
            );
            assert.strictEqual(abortFallbackCalled, false);
        });

        it('fails fast without network calls on non-vision models, empty payloads, or pre-aborted signals, and forwards AbortSignal to OpenAI', async () => {
            let geminiCalled = false;
            const spyClient: GeminiClientLike = {
                interactions: {
                    create: async () => {
                        geminiCalled = true;
                        return { status: 'completed', output_text: 'should not happen' };
                    },
                },
            };

            const lyriaService = new AIService('gemini', 'test_key', 'lyria-3.5', { geminiClient: spyClient });
            await assert.rejects(
                () => lyriaService.analyzeImage('abc', 'image/jpeg'),
                /lyria-3\.5.*gemini-4-hydrogen/
            );
            assert.strictEqual(geminiCalled, false);

            const o3MiniService = new AIService('openai', 'sk-test', 'o3-mini');
            await assert.rejects(
                () => o3MiniService.analyzeImage('abc', 'image/jpeg'),
                /o3-mini.*gpt-5\.4-mini/
            );

            const validService = new AIService('gemini', 'test_key', 'gemini-4-hydrogen', { geminiClient: spyClient });
            await assert.rejects(
                () => validService.analyzeImage('   ', 'image/jpeg'),
                /画像データまたはMIMEタイプが空です/
            );
            assert.strictEqual(geminiCalled, false);

            const preAborted = new AbortController();
            preAborted.abort();
            await assert.rejects(
                () => validService.analyzeImage('abc', 'image/jpeg', { signal: preAborted.signal }),
                (err: unknown) => err instanceof Error && err.name === 'AbortError'
            );
            assert.strictEqual(geminiCalled, false);

            // OpenAI receives signal and timeout in analyzeImage options
            const openaiService = new AIService('openai', 'sk-test', 'gpt-5.4-mini');
            const internal = openaiService as unknown as {
                openai: {
                    chat: {
                        completions: {
                            create: (
                                req: unknown,
                                opts?: { timeout?: number; signal?: AbortSignal }
                            ) => Promise<{ choices: { message: { content: string } }[] }>;
                        };
                    };
                };
            };
            const signalController = new AbortController();
            let receivedSignal: AbortSignal | undefined;
            internal.openai.chat.completions.create = async (_req, opts) => {
                receivedSignal = opts?.signal;
                return { choices: [{ message: { content: '都会の夜景に合うジャズ。' } }] };
            };
            const openaiResult = await openaiService.analyzeImage('abc', 'image/png', {
                signal: signalController.signal,
            });
            assert.strictEqual(openaiResult, '都会の夜景に合うジャズ。');
            assert.strictEqual(receivedSignal, signalController.signal);
        });
    });

    describe('OpenAI backend & edge-case normalization', () => {
        it('supports OpenAI backend with timeout=60000 for generateSchedule, filterTracksWithAI, and analyzeImage', async () => {
            const service = new AIService('openai', 'sk-test-key', 'gpt-5.4-mini');
            const capturedRequests: Array<{ req: unknown; opts?: { timeout?: number } }> = [];

            const internal = service as unknown as {
                openai: {
                    chat: {
                        completions: {
                            create: (
                                req: unknown,
                                opts?: { timeout?: number }
                            ) => Promise<{ choices: { message: { content: string } }[] }>;
                        };
                    };
                };
            };

            let mockContent = '';
            internal.openai.chat.completions.create = async (req, opts) => {
                capturedRequests.push({ req, opts });
                return {
                    choices: [{ message: { content: mockContent } }],
                };
            };

            // 1. generateSchedule with existingSchedule and personalContext
            mockContent = JSON.stringify({
                blocks: [
                    { start: '9:05', end: '11:30', queries: ['artist:"Bill Evans"'], thought: 'Morning jazz' },
                ],
            });
            const schedule = await service.generateSchedule(
                'Add morning jazz',
                [{ start: '14:00', end: '16:00', query: 'afternoon chill' }],
                'Prefer live recordings'
            );
            assert.strictEqual(schedule.length, 1);
            assert.strictEqual(schedule[0].start, '09:05');
            assert.strictEqual(schedule[0].end, '11:30');
            assert.strictEqual(schedule[0].query, 'artist:"Bill Evans"');
            assert.strictEqual(capturedRequests[0].opts?.timeout, 60_000);

            // 2. filterTracksWithAI when OpenAI wraps array in an arbitrary key
            mockContent = JSON.stringify({
                evaluated_tracks: [
                    {
                        index: 0,
                        score: 95,
                        vibeTag: '都会派グルーヴ',
                        selectionReason: 'Sophisticated groove',
                        energy: 15,
                        stage: 'peak',
                    },
                    {
                        index: 99,
                        score: 80,
                        vibeTag: '#InvalidIndex',
                        selectionReason: 'Out of bounds',
                    },
                ],
            });
            const evals = await service.filterTracksWithAI(
                'city pop night',
                [{ id: 'spotify:track:cp1', name: 'Plastic Love', artist: 'Mariya Takeuchi', album: 'VARIETY' }],
                'Smooth city pop'
            );
            assert.strictEqual(evals.length, 1);
            assert.strictEqual(evals[0].id, 'spotify:track:cp1');
            assert.strictEqual(evals[0].vibeTag, '#都会派グルーヴ');
            assert.strictEqual(evals[0].energy, 10);
            assert.strictEqual(evals[0].stage, 'peak');
            assert.strictEqual(capturedRequests[1].opts?.timeout, 60_000);

            // 3. analyzeImage via OpenAI vision
            mockContent = '静かな夜の書斎に似合う柔らかなピアノトリオ。';
            const visionDesc = await service.analyzeImage('abc123base64', 'image/png');
            assert.strictEqual(visionDesc, '静かな夜の書斎に似合う柔らかなピアノトリオ。');
            assert.strictEqual(capturedRequests.length, 3);
            assert.strictEqual(capturedRequests[2].opts?.timeout, 60_000);

            // 4. Empty OpenAI content throws concrete error instead of returning '[]' or 'No description.'
            mockContent = '   ';
            await assert.rejects(
                () => service.generateSchedule('chill'),
                /OpenAI returned an empty response.*有効な応答が返されませんでした/
            );
            await assert.rejects(
                () => service.analyzeImage('abc123base64', 'image/png'),
                /OpenAI vision returned an empty response.*有効な応答が返されませんでした/
            );
        });

        it('sanitizes empty or whitespace queries in generateSchedule using priorityTrack / userRequest fallback', async () => {
            const { client } = createMockGeminiClient(async () => ({
                status: 'completed',
                output_text: JSON.stringify([
                    { start: '10:00', end: '12:00', queries: ['   ', ''], priorityTrack: ' artist:"Nujabes" ', thought: ' Chill ' },
                    { start: '12:00', end: '14:00', queries: [], thought: 'Afternoon' },
                ]),
            }));

            const service = new AIService('gemini', 'test_key', undefined, { geminiClient: client });
            const items = await service.generateSchedule('lo-fi study');
            assert.strictEqual(items.length, 2);
            assert.deepStrictEqual(items[0].queries, ['artist:"Nujabes"']);
            assert.strictEqual(items[0].query, 'artist:"Nujabes"');
            assert.deepStrictEqual(items[1].queries, ['lo-fi study']);
            assert.strictEqual(items[1].query, 'lo-fi study');
        });

        it('formats concrete bilingual AI provider errors for 400, 401/403, 404 (with model name), 429, and 503', async () => {
            const err400 = formatAIProviderError(
                'gemini',
                'gemini-4-hydrogen',
                400,
                'Bad Request',
                JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } })
            );
            assert.match(err400.message, /Gemini API Error: 400 Bad Request - API key not valid/);
            assert.match(err400.message, /APIキーまたはリクエスト形式が無効です/);

            const err404 = formatAIProviderError('openai', 'gpt-nonexistent-99', 404, 'Not Found', 'The model does not exist');
            assert.match(err404.message, /OpenAI API Error: 404 Not Found/);
            assert.match(err404.message, /"gpt-nonexistent-99" が見つかりません/);

            const err429 = formatAIProviderError('gemini', 'gemini-4-hydrogen', 429, 'Too Many Requests', '{"error":{"message":"Quota exceeded"}}');
            assert.match(err429.message, /Quota exceeded/);
            assert.match(err429.message, /レート制限または利用枠の上限/);

            // Verify OpenAI SDK error status propagation in generateSchedule
            const service = new AIService('openai', 'sk-bad', 'gpt-bad-model');
            const internal = service as unknown as {
                openai: { chat: { completions: { create: () => Promise<never> } } };
            };
            internal.openai.chat.completions.create = async () => {
                const sdkErr = new Error('404 The model `gpt-bad-model` does not exist') as Error & { status?: number };
                sdkErr.status = 404;
                throw sdkErr;
            };
            await assert.rejects(
                async () => service.generateSchedule('jazz'),
                /gpt-bad-model.*が見つかりません/
            );
        });
    });
});
