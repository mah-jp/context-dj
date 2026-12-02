import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DJCore } from '../src/lib/dj-core';
import { DEFAULT_MODELS, DEFAULTS, STORAGE_KEYS } from '../src/lib/constants';
import {
    applyStoredConfigToDJ,
    formatScheduleRecallText,
    resolveAIConfigFromStorage,
} from '../src/lib/player-helpers';
import {
    normalizeVoiceLang,
    readSettingsFormStateFromStorage,
} from '../src/lib/settings-sync';
import { loadConfig, saveConfig } from '../src/cli/config';
import { resolveSetupAIConfig } from '../src/cli/setup';

describe('Legacy localStorage & CLI Backward Compatibility', () => {
    let store: Record<string, string> = {};

    beforeEach(() => {
        store = {};
        const localStorageMock = {
            getItem: (key: string) => store[key] ?? null,
            setItem: (key: string, value: string) => {
                store[key] = String(value);
            },
            removeItem: (key: string) => {
                delete store[key];
            },
            clear: () => {
                store = {};
            },
        };
        const g = globalThis as Record<string, unknown>;
        g.window = {
            localStorage: localStorageMock,
            dispatchEvent: () => true,
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        g.localStorage = localStorageMock;
    });

    it('resolves legacy localStorage lacking selected_ai_provider and migrates retired Gemini models', () => {
        // Legacy Gemini-only setup without selected_ai_provider
        store[STORAGE_KEYS.GEMINI_API_KEY] = 'AIza_legacy';
        store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-1.5-pro';
        assert.deepStrictEqual(resolveAIConfigFromStorage(), {
            provider: 'gemini',
            apiKey: 'AIza_legacy',
            model: 'gemini-4-hydrogen',
        });

        // Legacy lite model without selected_ai_provider
        store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-2.0-flash-lite';
        assert.strictEqual(resolveAIConfigFromStorage()?.model, 'gemini-3.5-flash-lite');

        // Legacy OpenAI-only setup without selected_ai_provider or openai_model
        delete store[STORAGE_KEYS.GEMINI_API_KEY];
        store[STORAGE_KEYS.OPENAI_API_KEY] = 'sk_legacy';
        assert.deepStrictEqual(resolveAIConfigFromStorage(), {
            provider: 'openai',
            apiKey: 'sk_legacy',
            model: DEFAULT_MODELS.OPENAI,
        });
    });

    it('applies legacy storage defaults to DJCore and supports getAIConfigSummary / clearLastError', () => {
        store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'gemini';
        store[STORAGE_KEYS.GEMINI_API_KEY] = 'AIza_legacy';
        store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-2.5-flash';
        // Legacy storage without AI_FILTERING_ENABLED key should default to true
        const dj = new DJCore('test_spotify_token');
        applyStoredConfigToDJ(dj);

        assert.deepStrictEqual(dj.getAIConfigSummary(), {
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
        });
        assert.strictEqual(dj.getDJStatus().config.aiFiltering, DEFAULTS.AI_FILTERING_ENABLED);

        // Simulate stale error then clear via clearLastError / initAI / clearAI
        (dj as unknown as { lastError: string | null }).lastError = 'Old error';
        assert.strictEqual(dj.getStateSnapshot().lastError, 'Old error');
        dj.clearLastError();
        assert.strictEqual(dj.getStateSnapshot().lastError, null);

        (dj as unknown as { lastError: string | null }).lastError = 'Stale error before switch';
        dj.initAI('openai', 'sk_new');
        assert.strictEqual(dj.getStateSnapshot().lastError, null);
        assert.deepStrictEqual(dj.getAIConfigSummary(), {
            provider: 'openai',
            model: DEFAULT_MODELS.OPENAI,
        });

        dj.clearAI();
        assert.strictEqual(dj.getAIConfigSummary(), null);
    });

    it('preserves legacy schedule recall, settings form hydration, and voice locale normalization', () => {
        assert.strictEqual(
            formatScheduleRecallText({
                start: '23:00',
                end: '01:00',
                query: 'piano jazz night',
            }),
            'piano jazz night'
        );

        assert.strictEqual(normalizeVoiceLang('ja_jp'), 'ja-JP');
        assert.strictEqual(normalizeVoiceLang('en'), 'en-US');
        assert.strictEqual(normalizeVoiceLang(undefined), DEFAULTS.VOICE_LANG);

        store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-3-flash-preview';
        const formState = readSettingsFormStateFromStorage('ja-JP');
        assert.strictEqual(formState.geminiModel, 'gemini-4-hydrogen');
        assert.strictEqual(formState.migratedGeminiModelFrom, 'gemini-3-flash-preview');
    });

    it('maintains CLI setup and config compatibility without browser globals', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-dj-legacy-cli-'));
        const cfgPath = path.join(tmpDir, 'config.json');
        const prevEnv = process.env.CONTEXT_DJ_CONFIG;
        process.env.CONTEXT_DJ_CONFIG = cfgPath;

        try {
            // Simulate legacy CLI config written with retired Gemini model
            fs.writeFileSync(
                cfgPath,
                JSON.stringify({
                    spotifyClientId: 'cid-cli',
                    spotifyRefreshToken: 'rt-cli',
                    aiProvider: 'gemini',
                    aiApiKey: 'AIza-cli',
                    aiModel: 'gemini-2.5-flash',
                }),
                'utf-8'
            );

            const loaded = loadConfig();
            assert.ok(loaded);
            assert.strictEqual(loaded.aiProvider, 'gemini');
            assert.strictEqual(loaded.aiModel, 'gemini-4-hydrogen');

            const setupDefault = resolveSetupAIConfig(loaded, '', 'Chill coastal walk');
            assert.deepStrictEqual(setupDefault, {
                aiProvider: 'gemini',
                aiModel: 'gemini-4-hydrogen',
                personalContext: 'Chill coastal walk',
            });

            const setupOpenAI = resolveSetupAIConfig(loaded, '2', '');
            assert.deepStrictEqual(setupOpenAI, {
                aiProvider: 'openai',
                aiModel: DEFAULT_MODELS.OPENAI,
            });

            const saved = saveConfig({
                aiModel: 'gemini-4-argon',
                personalContext: 'Chill coastal walk',
            });
            assert.strictEqual(saved.aiModel, 'gemini-4-argon');
            assert.strictEqual(saved.spotifyClientId, 'cid-cli');
        } finally {
            if (prevEnv === undefined) {
                delete process.env.CONTEXT_DJ_CONFIG;
            } else {
                process.env.CONTEXT_DJ_CONFIG = prevEnv;
            }
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
