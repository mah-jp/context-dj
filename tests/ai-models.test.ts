import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    GEMINI_DEFAULT_MODEL,
    GEMINI_MODEL_PRESETS,
    isLegacyGeminiModel,
    migrateGeminiModelName,
    resolveGeminiThinkingLevel,
} from '../src/lib/ai-models';
import {
    extractCleanErrorDetail,
    formatAIException,
    formatAIProviderError,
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
});
