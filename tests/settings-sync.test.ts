import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    readSettingsFormStateFromStorage,
    persistSettingsFormState,
    applySettingsStorageEvent,
    normalizeVoiceLang,
    hasStoredSpotifyTokens,
    hasUnsavedSettingsChanges,
    SettingsFormState,
} from '../src/lib/settings-sync';
import { DEFAULT_MODELS, DEFAULTS, STORAGE_KEYS } from '../src/lib/constants';

describe('settings-sync', () => {
    let store: Record<string, string> = {};
    let setCalls: Array<{ key: string; value: string }> = [];
    let removeCalls: string[] = [];

    beforeEach(() => {
        store = {};
        setCalls = [];
        removeCalls = [];
        const localStorageMock = {
            getItem: (key: string) => store[key] ?? null,
            setItem: (key: string, value: string) => {
                setCalls.push({ key, value: String(value) });
                store[key] = String(value);
            },
            removeItem: (key: string) => {
                removeCalls.push(key);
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

    describe('readSettingsFormStateFromStorage', () => {
        it('is completely pure (never writes to localStorage) and reports Gemini legacy model migrations', () => {
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_123';
            store[STORAGE_KEYS.GEMINI_API_KEY] = 'AIza_key';
            store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-2.5-pro';
            store[STORAGE_KEYS.AI_FILTERING_ENABLED] = 'false';
            store[STORAGE_KEYS.BACKGROUND_KEEP_ALIVE] = 'true';
            store[STORAGE_KEYS.VOICE_INPUT_LANG] = 'en';

            const state = readSettingsFormStateFromStorage('ja-JP');
            assert.strictEqual(setCalls.length, 0);
            assert.strictEqual(removeCalls.length, 0);
            assert.strictEqual(state.geminiModel, 'gemini-4-hydrogen');
            assert.strictEqual(state.migratedGeminiModelFrom, 'gemini-2.5-pro');
            assert.strictEqual(state.aiProvider, 'gemini');
            assert.strictEqual(state.aiFilteringEnabled, false);
            assert.strictEqual(state.backgroundKeepAlive, true);
            assert.strictEqual(state.voiceLang, 'en-US');
        });

        it('omits migratedGeminiModelFrom for current Gemini 4 and custom model names', () => {
            store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-4-carbon';
            const state = readSettingsFormStateFromStorage('ja-JP');
            assert.strictEqual(state.geminiModel, 'gemini-4-carbon');
            assert.strictEqual('migratedGeminiModelFrom' in state, false);
        });
    });

    describe('persistSettingsFormState', () => {
        it('migrates legacy Gemini models, trims inputs, and preserves OAuth tokens when Client ID is unchanged', () => {
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_same';
            store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = 'access_tok';
            store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN] = 'refresh_tok';

            const form: SettingsFormState = {
                spotifyClientId: '  cid_same  ',
                openAiKey: '  sk_test  ',
                openAiModel: '  ',
                geminiKey: '  AIza_test  ',
                geminiModel: 'gemini-flash-latest',
                aiProvider: 'gemini',
                personalPref: '  Acoustic jazz only  ',
                prefHistory: [],
                voiceLang: 'en-gb',
                backgroundKeepAlive: true,
                aiFilteringEnabled: false,
            };

            const saved = persistSettingsFormState(form);
            assert.strictEqual(saved.spotifyClientId, 'cid_same');
            assert.strictEqual(saved.openAiModel, DEFAULT_MODELS.OPENAI);
            assert.strictEqual(saved.geminiModel, 'gemini-4-hydrogen');
            assert.strictEqual(saved.voiceLang, 'en-GB');
            assert.strictEqual(store[STORAGE_KEYS.GEMINI_MODEL], 'gemini-4-hydrogen');
            assert.strictEqual(hasStoredSpotifyTokens(), true);
            assert.strictEqual(store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN], 'access_tok');
        });

        it('invalidates Spotify tokens when Client ID changes or is cleared, and deduplicates/caps prefHistory at 10', () => {
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_old';
            store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = 'old_access';
            store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN] = 'old_refresh';

            const existingHistory = Array.from({ length: 10 }, (_, i) => `pref_${i}`);
            const savedChanged = persistSettingsFormState({
                spotifyClientId: 'cid_new',
                openAiKey: '',
                openAiModel: DEFAULT_MODELS.OPENAI,
                geminiKey: 'AIza_1',
                geminiModel: 'gemini-4-hydrogen',
                aiProvider: 'gemini',
                personalPref: 'pref_5',
                prefHistory: existingHistory,
                voiceLang: 'ja-JP',
                backgroundKeepAlive: false,
                aiFilteringEnabled: true,
            });

            assert.strictEqual(hasStoredSpotifyTokens(), false);
            assert.strictEqual(store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN], undefined);
            assert.strictEqual(savedChanged.prefHistory.length, 10);
            assert.strictEqual(savedChanged.prefHistory[0], 'pref_5');
            assert.strictEqual(savedChanged.prefHistory.filter((p) => p === 'pref_5').length, 1);

            // Empty personalPref preserves existing history without inserting blank entries
            const savedBlankPref = persistSettingsFormState({
                ...savedChanged,
                personalPref: '   ',
            });
            assert.deepStrictEqual(savedBlankPref.prefHistory, savedChanged.prefHistory);
        });
    });

    describe('applySettingsStorageEvent', () => {
        it('updates individual settings keys cleanly, clears migration badge on current model, and resets on key === null', () => {
            const base: SettingsFormState = {
                spotifyClientId: 'cid_1',
                openAiKey: 'sk_1',
                openAiModel: DEFAULT_MODELS.OPENAI,
                geminiKey: 'AIza_1',
                geminiModel: 'gemini-4-hydrogen',
                migratedGeminiModelFrom: 'gemini-flash-latest',
                aiProvider: 'gemini',
                personalPref: 'draft pref',
                prefHistory: ['old'],
                voiceLang: 'ja-JP',
                backgroundKeepAlive: false,
                aiFilteringEnabled: true,
            };

            // Unrelated key returns exact same object reference
            assert.strictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.DJ_SCHEDULE, 'ja-JP'), base);

            // Specific key updates
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_2';
            assert.strictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.SPOTIFY_CLIENT_ID).spotifyClientId, 'cid_2');

            store[STORAGE_KEYS.OPENAI_MODEL] = 'gpt-5.4';
            assert.strictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.OPENAI_MODEL).openAiModel, 'gpt-5.4');

            store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-4-argon';
            const updatedGeminiModel = applySettingsStorageEvent(base, STORAGE_KEYS.GEMINI_MODEL);
            assert.strictEqual(updatedGeminiModel.geminiModel, 'gemini-4-argon');
            assert.strictEqual('migratedGeminiModelFrom' in updatedGeminiModel, false);

            store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-2.0-flash-lite';
            const migratedEvent = applySettingsStorageEvent(base, STORAGE_KEYS.GEMINI_MODEL);
            assert.strictEqual(migratedEvent.geminiModel, 'gemini-3.5-flash-lite');
            assert.strictEqual(migratedEvent.migratedGeminiModelFrom, 'gemini-2.0-flash-lite');

            store[STORAGE_KEYS.PERSONAL_PREFERENCE] = 'remote pref';
            assert.strictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.PERSONAL_PREFERENCE).personalPref, 'remote pref');

            store[STORAGE_KEYS.PERSONAL_PREFERENCE_HISTORY] = JSON.stringify(['p1', 'p2']);
            assert.deepStrictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.PERSONAL_PREFERENCE_HISTORY).prefHistory, ['p1', 'p2']);

            store[STORAGE_KEYS.VOICE_INPUT_LANG] = 'ko';
            assert.strictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.VOICE_INPUT_LANG).voiceLang, 'ko-KR');

            store[STORAGE_KEYS.BACKGROUND_KEEP_ALIVE] = 'true';
            assert.strictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.BACKGROUND_KEEP_ALIVE).backgroundKeepAlive, true);

            store[STORAGE_KEYS.AI_FILTERING_ENABLED] = 'false';
            assert.strictEqual(applySettingsStorageEvent(base, STORAGE_KEYS.AI_FILTERING_ENABLED).aiFilteringEnabled, false);

            // key === null (localStorage.clear()) resets to defaults
            store = {};
            const cleared = applySettingsStorageEvent(base, null, 'en-US');
            assert.strictEqual(cleared.spotifyClientId, '');
            assert.strictEqual(cleared.aiProvider, DEFAULTS.AI_PROVIDER);
            assert.strictEqual(cleared.voiceLang, 'en-US');
        });
    });

    describe('normalizeVoiceLang & hasStoredSpotifyTokens', () => {
        it('normalizes exact, underscore, primary, and unsupported locales cleanly', () => {
            assert.strictEqual(normalizeVoiceLang('ja_jp'), 'ja-JP');
            assert.strictEqual(normalizeVoiceLang('EN-gb'), 'en-GB');
            assert.strictEqual(normalizeVoiceLang('fr-CA'), 'fr-FR');
            assert.strictEqual(normalizeVoiceLang('de'), 'de-DE');
            assert.strictEqual(normalizeVoiceLang('invalid-tag'), DEFAULTS.VOICE_LANG);
            assert.strictEqual(normalizeVoiceLang(null), DEFAULTS.VOICE_LANG);
        });

        it('requires both non-empty clientId and at least one stored token', () => {
            assert.strictEqual(hasStoredSpotifyTokens(), false);
            store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = 'tok';
            assert.strictEqual(hasStoredSpotifyTokens(), false);
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = '   ';
            assert.strictEqual(hasStoredSpotifyTokens(), false);
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_ok';
            assert.strictEqual(hasStoredSpotifyTokens(), true);
        });
    });

    describe('hasUnsavedSettingsChanges', () => {
        const baseSaved: SettingsFormState = {
            spotifyClientId: 'cid_1',
            openAiKey: 'sk_1',
            openAiModel: DEFAULT_MODELS.OPENAI,
            geminiKey: 'AIza_1',
            geminiModel: 'gemini-4-hydrogen',
            aiProvider: 'gemini',
            personalPref: 'Chill acoustic',
            prefHistory: ['Chill acoustic'],
            voiceLang: 'ja-JP',
            backgroundKeepAlive: false,
            aiFilteringEnabled: true,
        };

        it('returns false for equivalent trimmed/normalized values and metadata-only differences', () => {
            assert.strictEqual(hasUnsavedSettingsChanges(baseSaved, { ...baseSaved }), false);
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, {
                    ...baseSaved,
                    spotifyClientId: '  cid_1  ',
                    openAiKey: '  sk_1 ',
                    openAiModel: ` ${DEFAULT_MODELS.OPENAI} `,
                    geminiKey: ' AIza_1 ',
                    geminiModel: '  gemini-4-hydrogen  ',
                    personalPref: '  Chill acoustic  ',
                    voiceLang: 'ja_jp',
                    prefHistory: ['different history entry'],
                    migratedGeminiModelFrom: 'gemini-2.5-pro',
                }),
                false
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, {
                    ...baseSaved,
                    geminiModel: '',
                }),
                false
            );
        });

        it('returns true whenever any editable configuration field changes', () => {
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, spotifyClientId: 'cid_2' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, openAiKey: 'sk_2' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, openAiModel: 'gpt-4o' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, geminiKey: 'AIza_2' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, geminiModel: 'gemini-4-argon' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, aiProvider: 'openai' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, personalPref: 'Jazz piano' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, voiceLang: 'en-US' }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, backgroundKeepAlive: true }),
                true
            );
            assert.strictEqual(
                hasUnsavedSettingsChanges(baseSaved, { ...baseSaved, aiFilteringEnabled: false }),
                true
            );
        });
    });
});
