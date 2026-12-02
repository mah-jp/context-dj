import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    GEMINI_DEFAULT_MODEL,
    GEMINI_MODEL_PRESETS,
    GEMINI_SUPPORTED_IMAGE_MIME_TYPES,
    getModelImageSupport,
    isLegacyGeminiModel,
    migrateGeminiModelName,
    resolveGeminiThinkingLevel,
} from '../src/lib/ai-models';
import {
    extractCleanErrorDetail,
    formatAIException,
    formatAIProviderError,
    formatBilingualErrorMessage,
} from '../src/lib/ai-errors';

describe('ai-models', () => {
    describe('GEMINI_MODEL_PRESETS & default', () => {
        it('uses gemini-4-hydrogen as default and includes recommended preset metadata', () => {
            assert.strictEqual(GEMINI_DEFAULT_MODEL, 'gemini-4-hydrogen');
            assert.strictEqual(GEMINI_MODEL_PRESETS[0].id, 'gemini-4-hydrogen');
            assert.strictEqual(GEMINI_MODEL_PRESETS[0].recommended, true);
            const ids = GEMINI_MODEL_PRESETS.map((p) => p.id);
            assert.ok(ids.includes('gemini-4-argon'));
            assert.ok(ids.includes('gemini-4-neon'));
            assert.ok(ids.includes('gemini-4-carbon'));
            assert.ok(ids.includes('gemini-3.5-flash-lite'));
        });
    });

    describe('migrateGeminiModelName & isLegacyGeminiModel', () => {
        it('returns default without migratedFrom for null, undefined, empty, or whitespace-only inputs', () => {
            assert.deepStrictEqual(migrateGeminiModelName(undefined), { model: 'gemini-4-hydrogen' });
            assert.deepStrictEqual(migrateGeminiModelName(null), { model: 'gemini-4-hydrogen' });
            assert.deepStrictEqual(migrateGeminiModelName(''), { model: 'gemini-4-hydrogen' });
            assert.deepStrictEqual(migrateGeminiModelName('   \t\n '), { model: 'gemini-4-hydrogen' });
            assert.strictEqual(isLegacyGeminiModel(''), false);
            assert.strictEqual(isLegacyGeminiModel(null), false);
        });

        it('migrates legacy default, deprecated 2.5, and shut-down 1.5/2.0/3-preview standard models to gemini-4-hydrogen', () => {
            const legacyToDefault = [
                'gemini-flash-latest',
                'GEMINI-FLASH-LATEST',
                '  gemini-pro-latest  ',
                'gemini-2.5-flash',
                'Gemini-2.5-Pro',
                'gemini-2.5-flash-preview-09-2025',
                'gemini-2.0-flash',
                'gemini-2.0-flash-001',
                'gemini-1.5-pro',
                'gemini-1.5-flash-8b',
                'gemini-3-pro-preview',
                'gemini-3-flash-preview',
            ];

            for (const raw of legacyToDefault) {
                const res = migrateGeminiModelName(raw);
                assert.strictEqual(res.model, 'gemini-4-hydrogen', `expected default for ${raw}`);
                assert.strictEqual(res.migratedFrom, raw.trim(), `expected migratedFrom for ${raw}`);
                assert.strictEqual(isLegacyGeminiModel(raw), true, `expected legacy=true for ${raw}`);
            }
        });

        it('migrates legacy lite models to gemini-3.5-flash-lite', () => {
            const legacyLite = [
                'gemini-2.0-flash-lite',
                'gemini-2.0-flash-lite-001',
                'gemini-2.5-flash-lite',
                'gemini-3.1-flash-lite-preview',
                'gemini-flash-lite-latest',
                '  GEMINI-2.5-FLASH-LITE  ',
            ];

            for (const raw of legacyLite) {
                const res = migrateGeminiModelName(raw);
                assert.strictEqual(res.model, 'gemini-3.5-flash-lite', `expected 3.5-flash-lite for ${raw}`);
                assert.strictEqual(res.migratedFrom, raw.trim());
                assert.strictEqual(isLegacyGeminiModel(raw), true);
            }
        });

        it('preserves current Gemini 4, supported 3.x, and custom model IDs without migration', () => {
            const currentAndCustom = [
                'gemini-4-hydrogen',
                'gemini-4-argon',
                'gemini-4-neon',
                'gemini-4-carbon',
                'gemini-3.8-flash',
                'gemini-3.6-flash',
                'gemini-3.5-flash-lite',
                'gemini-custom-pro',
                '  my-fine-tuned-Gemini-Model  ',
            ];

            for (const raw of currentAndCustom) {
                const res = migrateGeminiModelName(raw);
                assert.strictEqual(res.model, raw.trim());
                assert.strictEqual(res.migratedFrom, undefined);
                assert.strictEqual(isLegacyGeminiModel(raw), false);
            }
        });
    });

    describe('resolveGeminiThinkingLevel', () => {
        it('returns medium for schedule and low for filter/vision on Gemini 4 & 3.6/3.8 models', () => {
            for (const model of ['gemini-4-hydrogen', 'gemini-4-argon', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-3.6-flash']) {
                assert.strictEqual(resolveGeminiThinkingLevel(model, 'schedule'), 'medium');
                assert.strictEqual(resolveGeminiThinkingLevel(model, 'filter'), 'low');
                assert.strictEqual(resolveGeminiThinkingLevel(model, 'vision'), 'low');
            }
        });

        it('returns low for schedule and minimal for filter/vision on gemini-3.5-flash-lite', () => {
            assert.strictEqual(resolveGeminiThinkingLevel('gemini-3.5-flash-lite', 'schedule'), 'low');
            assert.strictEqual(resolveGeminiThinkingLevel('gemini-3.5-flash-lite', 'filter'), 'minimal');
            assert.strictEqual(resolveGeminiThinkingLevel('gemini-3.5-flash-lite', 'vision'), 'minimal');
        });

        it('returns undefined for custom, empty, or unknown model IDs', () => {
            assert.strictEqual(resolveGeminiThinkingLevel('gemini-custom-pro', 'schedule'), undefined);
            assert.strictEqual(resolveGeminiThinkingLevel('', 'filter'), undefined);
            assert.strictEqual(resolveGeminiThinkingLevel('   ', 'vision'), undefined);
        });
    });

    describe('GEMINI_SUPPORTED_IMAGE_MIME_TYPES & getModelImageSupport', () => {
        it('lists official Gemini vision MIME types and excludes GIF/SVG', () => {
            for (const mime of ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif']) {
                assert.strictEqual(GEMINI_SUPPORTED_IMAGE_MIME_TYPES.has(mime), true, `expected ${mime} supported`);
            }
            assert.strictEqual(GEMINI_SUPPORTED_IMAGE_MIME_TYPES.has('image/gif'), false);
            assert.strictEqual(GEMINI_SUPPORTED_IMAGE_MIME_TYPES.has('image/svg+xml'), false);
        });

        it('reports multimodal support for Gemini 4 presets, 3.x vision models, Gemma 4, and custom IDs', () => {
            for (const model of [
                undefined,
                null,
                '',
                'gemini-4-hydrogen',
                'gemini-4-argon',
                'gemini-4-neon',
                'gemini-4-carbon',
                'gemini-3.5-flash-lite',
                'gemini-3.8-flash',
                'gemini-3.6-flash',
                'gemini-3.1-pro-preview',
                'gemma-4-31b-it',
                'gemini-custom-vision',
                'gemini-2.5-flash',
            ]) {
                const support = getModelImageSupport('gemini', model);
                assert.strictEqual(support.supported, true, `expected Gemini model ${String(model)} supported`);
            }
        });

        it('reports concrete bilingual incompatibility reasons for known non-vision Gemini models', () => {
            const nonVisionGemini = [
                'lyria-3.5',
                'gemini-3.8-flash-tts',
                'gemini-3.1-flash-tts-preview',
                'gemini-3.5-transcribe',
                'gemini-embedding-2',
                'gemini-embedding-001',
                'text-embedding-004',
                'imagen-3.0-generate-002',
                'veo-3.0-generate-preview',
            ];

            for (const model of nonVisionGemini) {
                const support = getModelImageSupport('gemini', model);
                assert.strictEqual(support.supported, false, `expected ${model} unsupported`);
                assert.ok(support.reasonEn && support.reasonEn.includes(model));
                assert.ok(support.reasonJa && support.reasonJa.includes(model));
                assert.match(support.reasonJa || '', /gemini-4-hydrogen/);
            }
        });

        it('distinguishes OpenAI vision models from non-vision reasoning/legacy/audio/embedding models', () => {
            for (const model of [undefined, '', 'gpt-5.4-mini', 'gpt-4o', 'gpt-4o-mini', 'gpt-4-turbo', 'gpt-4.1', 'o3', 'custom-openai']) {
                assert.strictEqual(getModelImageSupport('openai', model).supported, true, `expected OpenAI ${String(model)} supported`);
            }

            const nonVisionOpenAI = [
                'o1-mini',
                'o1-preview',
                'o3-mini',
                'o3-mini-high',
                'gpt-3.5-turbo',
                'gpt-4',
                'gpt-4-0613',
                'gpt-4-32k',
                'text-embedding-3-small',
                'whisper-1',
                'tts-1',
                'gpt-4o-mini-tts',
                'gpt-4o-transcribe',
                'gpt-4o-mini-transcribe',
                'gpt-4o-audio-preview',
                'gpt-audio-1',
                'gpt-realtime-1',
                'dall-e-3',
                'gpt-image-1',
            ];
            for (const model of nonVisionOpenAI) {
                const support = getModelImageSupport('openai', model);
                assert.strictEqual(support.supported, false, `expected OpenAI ${model} unsupported`);
                assert.ok(support.reasonEn && support.reasonEn.includes(model));
                assert.ok(support.reasonJa && support.reasonJa.includes(model));
            }
        });
    });
});

describe('ai-errors', () => {
    it('extractCleanErrorDetail parses nested JSON error payloads and sanitizes plain text', () => {
        assert.strictEqual(
            extractCleanErrorDetail(JSON.stringify({ error: { message: '  Invalid   key  ' } })),
            'Invalid key'
        );
        assert.strictEqual(
            extractCleanErrorDetail(JSON.stringify({ error: 'quota_exceeded' })),
            'quota_exceeded'
        );
        assert.strictEqual(
            extractCleanErrorDetail(JSON.stringify({ message: 'Bad request\npayload' })),
            'Bad request payload'
        );
        assert.strictEqual(extractCleanErrorDetail('Plain\n  error\ttext'), 'Plain error text');
    });

    it('formatAIProviderError generates actionable bilingual hints for HTTP status codes', () => {
        const err400 = formatAIProviderError('gemini', 'gemini-4-hydrogen', 400, 'Bad Request', 'INVALID_ARGUMENT');
        assert.match(err400.message, /Gemini API Error: 400 Bad Request/);
        assert.match(err400.message, /APIキーまたはリクエスト形式が無効です/);

        const err401 = formatAIProviderError('openai', 'gpt-5.4-mini', 401, 'Unauthorized', 'Invalid key');
        assert.match(err401.message, /OpenAI API Error: 401 Unauthorized/);
        assert.match(err401.message, /APIキーが無効か権限がありません/);

        const err403 = formatAIProviderError('gemini', 'gemini-4-hydrogen', 403, 'Forbidden', 'Permission denied');
        assert.match(err403.message, /APIキーが無効か権限がありません/);

        const err404Gemini = formatAIProviderError('gemini', 'gemini-missing', 404, 'Not Found', 'Model not found');
        assert.match(err404Gemini.message, /"gemini-missing" が見つかりません/);
        assert.match(err404Gemini.message, /gemini-4-hydrogen/);

        const err429 = formatAIProviderError('gemini', 'gemini-4-hydrogen', 429, 'Too Many Requests', 'RESOURCE_EXHAUSTED');
        assert.match(err429.message, /レート制限または利用枠の上限/);

        const err503 = formatAIProviderError('openai', 'gpt-5.4-mini', 503, 'Service Unavailable', 'Overloaded');
        assert.match(err503.message, /一時的なサーバーエラー/);
    });

    it('formatAIException handles SDK statusCode, body, cause, network, timeout, incomplete, safety, and SyntaxError', () => {
        const sdkErr = Object.assign(new Error('Upstream failed'), {
            statusCode: 429,
            body: JSON.stringify({ error: { message: 'RESOURCE_EXHAUSTED: Rate limit hit' } }),
        });
        const formattedSdk = formatAIException('gemini', 'gemini-4-hydrogen', sdkErr);
        assert.match(formattedSdk.message, /Gemini API Error: 429/);
        assert.match(formattedSdk.message, /RESOURCE_EXHAUSTED: Rate limit hit/);
        assert.match(formattedSdk.message, /レート制限/);

        const nestedCauseErr = Object.assign(new Error('Continuation interrupted'), {
            name: 'ContinuationInterruptedError',
            cause: Object.assign(new Error('Gateway timeout'), { status: 504 }),
        });
        const formattedCause = formatAIException('gemini', 'gemini-4-hydrogen', nestedCauseErr);
        assert.match(formattedCause.message, /Gemini API Error: 504/);
        assert.match(formattedCause.message, /一時的なサーバーエラー/);

        const netErr = new TypeError('Failed to fetch');
        const formattedNet = formatAIException('gemini', 'gemini-4-hydrogen', netErr);
        assert.match(formattedNet.message, /ネットワークエラーが発生しました/);

        const timeoutErr = Object.assign(new Error('Request aborted'), { name: 'APIUserAbortError' });
        const formattedTimeout = formatAIException('gemini', 'gemini-4-hydrogen', timeoutErr);
        assert.match(formattedTimeout.message, /タイムアウトしました/);

        const incompleteErr = new Error('Gemini interaction budget_exceeded');
        const formattedIncomplete = formatAIException('gemini', 'gemini-4-hydrogen', incompleteErr);
        assert.match(formattedIncomplete.message, /途中で打ち切られました/);

        const safetyErr = new Error('Response blocked by safety filter');
        const formattedSafety = formatAIException('gemini', 'gemini-4-hydrogen', safetyErr);
        assert.match(formattedSafety.message, /有効な応答が返されませんでした/);

        const syntaxErr = new SyntaxError('Unexpected token } in JSON at position 12');
        const formattedSyntax = formatAIException('gemini', 'gemini-4-hydrogen', syntaxErr, 'Schedule JSON parse');
        assert.match(formattedSyntax.message, /Schedule JSON parse: Failed to parse AI JSON response/);
        assert.match(formattedSyntax.message, /応答JSONの解析に失敗しました/);
    });

    it('unwraps nested httpMeta @google/genai errors and surfaces 404 model hint when status is undefined with NOT_FOUND', () => {
        const httpMetaPayload = JSON.stringify({
            httpMeta: { response: {}, request: {} },
            error: {
                httpMeta: { response: { status: 404 }, request: { url: 'https://example.invalid' } },
                error: {
                    code: 404,
                    message: 'models/gemini-old-xyz is not found for API version v1beta',
                    status: 'NOT_FOUND',
                },
            },
        });
        const unwrapped = extractCleanErrorDetail(httpMetaPayload);
        assert.strictEqual(unwrapped, 'models/gemini-old-xyz is not found for API version v1beta');
        assert.doesNotMatch(unwrapped, /httpMeta/);

        const sdkHttpMetaErr = Object.assign(new Error('NotFoundError'), {
            status: 404,
            error: {
                httpMeta: { response: {}, request: {} },
                error: { code: 404, message: 'Requested entity was not found', status: 'NOT_FOUND' },
            },
        });
        const formattedHttpMeta = formatAIException('gemini', 'gemini-old-xyz', sdkHttpMetaErr);
        assert.doesNotMatch(formattedHttpMeta.message, /httpMeta/);
        assert.match(formattedHttpMeta.message, /Requested entity was not found/);
        assert.match(formattedHttpMeta.message, /"gemini-old-xyz" が見つかりません/);

        // When status is undefined (e.g. failed interaction.errors item with code NOT_FOUND), still emit 404 model hint
        const interactionNotFound = formatAIProviderError(
            'gemini',
            'gemini-missing-model',
            undefined,
            '',
            'NOT_FOUND: Model not found'
        );
        assert.match(interactionNotFound.message, /"gemini-missing-model" が見つかりません/);
        assert.match(interactionNotFound.message, /gemini-4-hydrogen/);
    });

    it('classifies image not supported / unsupported mime_type before generic 400 API key hints and undefined status network errors', () => {
        const err400ImageNotSupported = formatAIProviderError(
            'gemini',
            'gemini-4-hydrogen',
            400,
            'Bad Request',
            JSON.stringify({ error: { message: 'Image input is not supported for this request' } })
        );
        assert.match(err400ImageNotSupported.message, /"gemini-4-hydrogen"/);
        assert.match(err400ImageNotSupported.message, /画像入力/);
        assert.doesNotMatch(err400ImageNotSupported.message, /APIキーまたはリクエスト形式が無効です/);

        const err400Mime = formatAIProviderError(
            'gemini',
            'gemini-4-hydrogen',
            400,
            'Bad Request',
            'Unsupported mime_type: image/gif'
        );
        assert.match(err400Mime.message, /MIMEタイプ|画像形式/);
        assert.match(err400Mime.message, /gemini-4-hydrogen/);
        assert.doesNotMatch(err400Mime.message, /APIキーまたはリクエスト形式が無効です/);

        const errUndefinedImage = formatAIException(
            'openai',
            'gpt-custom-text',
            new Error('This model does not support image inputs')
        );
        assert.match(errUndefinedImage.message, /"gpt-custom-text"/);
        assert.match(errUndefinedImage.message, /画像入力/);
        assert.doesNotMatch(errUndefinedImage.message, /ネットワーク接続と設定を確認してください/);

        // Additional real-world 400 phrasings must trigger image/MIME hints rather than API key hints
        const additional400Phrasings = [
            { detail: 'The image format is not supported', expectFormatHint: true },
            { detail: 'Multimodal input is not enabled for this model', expectFormatHint: false },
            { detail: 'Unable to process input image', expectFormatHint: false },
            { detail: 'Media type image/gif is not supported', expectFormatHint: true },
        ];
        for (const testCase of additional400Phrasings) {
            const err = formatAIProviderError('gemini', 'gemini-4-hydrogen', 400, 'Bad Request', testCase.detail);
            assert.doesNotMatch(err.message, /APIキーまたはリクエスト形式が無効です/, `unexpected key hint for ${testCase.detail}`);
            // When gemini-4-hydrogen is already selected, never contradictorily tell user to switch to gemini-4-hydrogen
            assert.doesNotMatch(err.message, /画像対応モデル（gemini-4-hydrogen）を選択/, `contradictory switch hint for ${testCase.detail}`);
            if (testCase.expectFormatHint) {
                assert.match(err.message, /MIMEタイプ|画像形式/, `expected format hint for ${testCase.detail}`);
            } else {
                assert.match(err.message, /画像入力リクエストがAPI側で拒否/, `expected rejection hint for ${testCase.detail}`);
            }
        }
    });

    it('formatBilingualErrorMessage preserves bilingual errors and wraps English-only or empty errors', () => {
        const alreadyBilingual = new Error('Gemini API Error: 400 (画像形式が未対応です)');
        assert.strictEqual(
            formatBilingualErrorMessage(alreadyBilingual, 'Image analysis failed', '画像の解析に失敗しました'),
            'Gemini API Error: 400 (画像形式が未対応です)'
        );

        const englishOnly = new Error('Canvas decode failed');
        assert.strictEqual(
            formatBilingualErrorMessage(englishOnly, 'Image analysis failed', '画像の解析に失敗しました'),
            'Image analysis failed: Canvas decode failed (画像の解析に失敗しました)'
        );

        const prefixedEnglish = new Error('Image analysis failed: invalid payload');
        assert.strictEqual(
            formatBilingualErrorMessage(prefixedEnglish, 'Image analysis failed', '画像の解析に失敗しました'),
            'Image analysis failed: invalid payload (画像の解析に失敗しました)'
        );

        assert.strictEqual(
            formatBilingualErrorMessage(null, 'Image analysis failed', '画像の解析に失敗しました'),
            'Image analysis failed (画像の解析に失敗しました)'
        );
    });
});
