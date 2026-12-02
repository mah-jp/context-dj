import { DEFAULT_MODELS, DEFAULTS, STORAGE_KEYS } from './constants';
import { migrateGeminiModelName } from './ai-models';
import { getStorageItem, setStorageItem, removeStorageItem, getStoredJSON, setStoredJSON } from './storage';
import { AIProvider } from './types';

export const SPOTIFY_AUTH_SYNC_EVENT = 'contextdj:spotify-auth-sync';

export const SUPPORTED_VOICE_LANGS = [
    'ja-JP',
    'en-US',
    'en-GB',
    'es-ES',
    'fr-FR',
    'de-DE',
    'ko-KR',
    'zh-CN',
] as const;

const VOICE_LANG_PRIMARY_MAP: Record<string, string> = {
    ja: 'ja-JP',
    en: 'en-US',
    es: 'es-ES',
    fr: 'fr-FR',
    de: 'de-DE',
    ko: 'ko-KR',
    zh: 'zh-CN',
};

export interface SettingsFormState {
    spotifyClientId: string;
    openAiKey: string;
    openAiModel: string;
    geminiKey: string;
    geminiModel: string;
    migratedGeminiModelFrom?: string;
    aiProvider: AIProvider;
    personalPref: string;
    prefHistory: string[];
    voiceLang: string;
    backgroundKeepAlive: boolean;
    aiFilteringEnabled: boolean;
}

export const SERVER_DEFAULT_SETTINGS_FORM: SettingsFormState = {
    spotifyClientId: '',
    openAiKey: '',
    openAiModel: DEFAULT_MODELS.OPENAI,
    geminiKey: '',
    geminiModel: DEFAULT_MODELS.GEMINI,
    aiProvider: DEFAULTS.AI_PROVIDER,
    personalPref: '',
    prefHistory: [],
    voiceLang: DEFAULTS.VOICE_LANG,
    backgroundKeepAlive: false,
    aiFilteringEnabled: DEFAULTS.AI_FILTERING_ENABLED,
};

/**
 * Normalizes a browser/OS or stored locale tag (e.g. "ja", "en", "en-gb", "pt-BR")
 * into one of the supported Settings `<select>` voice input languages, falling back to `DEFAULTS.VOICE_LANG` ("ja-JP").
 */
export function normalizeVoiceLang(rawLang?: string | null): string {
    if (!rawLang) return DEFAULTS.VOICE_LANG;
    const trimmed = rawLang.trim().replace(/_/g, '-');
    if (!trimmed) return DEFAULTS.VOICE_LANG;

    const exactMatch = SUPPORTED_VOICE_LANGS.find(
        (opt) => opt.toLowerCase() === trimmed.toLowerCase()
    );
    if (exactMatch) return exactMatch;

    const primary = trimmed.split('-')[0].toLowerCase();
    return VOICE_LANG_PRIMARY_MAP[primary] || DEFAULTS.VOICE_LANG;
}

export function getDefaultVoiceLang(): string {
    if (typeof navigator !== 'undefined' && navigator.language) {
        return normalizeVoiceLang(navigator.language);
    }
    return DEFAULTS.VOICE_LANG;
}

export function hasStoredSpotifyTokens(): boolean {
    const hasClientId = Boolean(getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '').trim());
    if (!hasClientId) return false;
    return Boolean(
        getStorageItem(STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN, '') ||
        getStorageItem(STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN, '')
    );
}

export function subscribeSpotifySessionStore(onStoreChange: () => void): () => void {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return () => {};
    }
    const handleStorage = (e: StorageEvent) => {
        if (
            e.key === null ||
            e.key === STORAGE_KEYS.SPOTIFY_CLIENT_ID ||
            e.key === STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN ||
            e.key === STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN ||
            e.key === STORAGE_KEYS.SPOTIFY_EXPIRES_AT
        ) {
            onStoreChange();
        }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(SPOTIFY_AUTH_SYNC_EVENT, onStoreChange);
    return () => {
        window.removeEventListener('storage', handleStorage);
        window.removeEventListener(SPOTIFY_AUTH_SYNC_EVENT, onStoreChange);
    };
}

export function notifySpotifyAuthStateChanged(): void {
    if (
        typeof window !== 'undefined' &&
        typeof window.dispatchEvent === 'function' &&
        typeof Event === 'function'
    ) {
        window.dispatchEvent(new Event(SPOTIFY_AUTH_SYNC_EVENT));
    }
}

export function clearSpotifySessionStorage(): void {
    removeStorageItem(STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN);
    removeStorageItem(STORAGE_KEYS.SPOTIFY_EXPIRES_AT);
    removeStorageItem(STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN);
    removeStorageItem(STORAGE_KEYS.SPOTIFY_VERIFIER);
    removeStorageItem(STORAGE_KEYS.SPOTIFY_AUTH_STATE);
    notifySpotifyAuthStateChanged();
}

export function resolveInitialAIProviderFromStorage(): AIProvider {
    const savedProvider = getStorageItem(STORAGE_KEYS.SELECTED_AI_PROVIDER, '').trim();
    if (savedProvider === 'gemini' || savedProvider === 'openai') {
        return savedProvider;
    }
    const hasGemini = Boolean(getStorageItem(STORAGE_KEYS.GEMINI_API_KEY, '').trim());
    const hasOpenAi = Boolean(getStorageItem(STORAGE_KEYS.OPENAI_API_KEY, '').trim());
    return hasGemini && !hasOpenAi ? 'gemini' : DEFAULTS.AI_PROVIDER;
}

export function readSettingsFormStateFromStorage(
    defaultVoiceLang: string = getDefaultVoiceLang()
): SettingsFormState {
    const savedFiltering = getStorageItem(STORAGE_KEYS.AI_FILTERING_ENABLED, '');
    const geminiMigration = migrateGeminiModelName(getStorageItem(STORAGE_KEYS.GEMINI_MODEL, ''));
    return {
        spotifyClientId: getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, ''),
        openAiKey: getStorageItem(STORAGE_KEYS.OPENAI_API_KEY, ''),
        openAiModel: getStorageItem(STORAGE_KEYS.OPENAI_MODEL, '') || DEFAULT_MODELS.OPENAI,
        geminiKey: getStorageItem(STORAGE_KEYS.GEMINI_API_KEY, ''),
        geminiModel: geminiMigration.model,
        ...(geminiMigration.migratedFrom
            ? { migratedGeminiModelFrom: geminiMigration.migratedFrom }
            : {}),
        aiProvider: resolveInitialAIProviderFromStorage(),
        personalPref: getStorageItem(STORAGE_KEYS.PERSONAL_PREFERENCE, ''),
        prefHistory: getStoredJSON<string[]>(STORAGE_KEYS.PERSONAL_PREFERENCE_HISTORY, []),
        voiceLang: normalizeVoiceLang(getStorageItem(STORAGE_KEYS.VOICE_INPUT_LANG, '') || defaultVoiceLang),
        backgroundKeepAlive: getStorageItem(STORAGE_KEYS.BACKGROUND_KEEP_ALIVE, '') === 'true',
        aiFilteringEnabled: savedFiltering === '' ? DEFAULTS.AI_FILTERING_ENABLED : savedFiltering === 'true',
    };
}

/**
 * Applies a cross-tab `StorageEvent` (`key === null` on `localStorage.clear()` or a specific key)
 * to `SettingsFormState` without clobbering unrelated in-progress form fields during background playback.
 */
export function applySettingsStorageEvent(
    prev: SettingsFormState,
    key: string | null,
    defaultVoiceLang: string = getDefaultVoiceLang()
): SettingsFormState {
    if (key === null) {
        return readSettingsFormStateFromStorage(defaultVoiceLang);
    }

    switch (key) {
        case STORAGE_KEYS.SPOTIFY_CLIENT_ID:
            return { ...prev, spotifyClientId: getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '') };
        case STORAGE_KEYS.OPENAI_API_KEY:
            return {
                ...prev,
                openAiKey: getStorageItem(STORAGE_KEYS.OPENAI_API_KEY, ''),
                aiProvider: resolveInitialAIProviderFromStorage(),
            };
        case STORAGE_KEYS.OPENAI_MODEL:
            return {
                ...prev,
                openAiModel: getStorageItem(STORAGE_KEYS.OPENAI_MODEL, '') || DEFAULT_MODELS.OPENAI,
            };
        case STORAGE_KEYS.GEMINI_API_KEY:
            return {
                ...prev,
                geminiKey: getStorageItem(STORAGE_KEYS.GEMINI_API_KEY, ''),
                aiProvider: resolveInitialAIProviderFromStorage(),
            };
        case STORAGE_KEYS.GEMINI_MODEL: {
            const geminiMigration = migrateGeminiModelName(
                getStorageItem(STORAGE_KEYS.GEMINI_MODEL, '')
            );
            const next: SettingsFormState = {
                ...prev,
                geminiModel: geminiMigration.model,
            };
            if (geminiMigration.migratedFrom) {
                next.migratedGeminiModelFrom = geminiMigration.migratedFrom;
            } else {
                delete next.migratedGeminiModelFrom;
            }
            return next;
        }
        case STORAGE_KEYS.SELECTED_AI_PROVIDER:
            return { ...prev, aiProvider: resolveInitialAIProviderFromStorage() };
        case STORAGE_KEYS.PERSONAL_PREFERENCE:
            return { ...prev, personalPref: getStorageItem(STORAGE_KEYS.PERSONAL_PREFERENCE, '') };
        case STORAGE_KEYS.PERSONAL_PREFERENCE_HISTORY:
            return {
                ...prev,
                prefHistory: getStoredJSON<string[]>(STORAGE_KEYS.PERSONAL_PREFERENCE_HISTORY, []),
            };
        case STORAGE_KEYS.VOICE_INPUT_LANG:
            return {
                ...prev,
                voiceLang: normalizeVoiceLang(
                    getStorageItem(STORAGE_KEYS.VOICE_INPUT_LANG, '') || defaultVoiceLang
                ),
            };
        case STORAGE_KEYS.BACKGROUND_KEEP_ALIVE:
            return {
                ...prev,
                backgroundKeepAlive: getStorageItem(STORAGE_KEYS.BACKGROUND_KEEP_ALIVE, '') === 'true',
            };
        case STORAGE_KEYS.AI_FILTERING_ENABLED: {
            const savedFiltering = getStorageItem(STORAGE_KEYS.AI_FILTERING_ENABLED, '');
            return {
                ...prev,
                aiFilteringEnabled:
                    savedFiltering === '' ? DEFAULTS.AI_FILTERING_ENABLED : savedFiltering === 'true',
            };
        }
        default:
            return prev;
    }
}

/**
 * Normalizes and persists `SettingsFormState` to `localStorage`.
 * Invalidates stored OAuth session tokens whenever `SPOTIFY_CLIENT_ID` is cleared or changed
 * to a different Spotify App ID so session UI and token state never contradict each other.
 */
export function persistSettingsFormState(form: SettingsFormState): SettingsFormState {
    const prevStoredClientId = getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '').trim();
    const cleanClientId = form.spotifyClientId.trim();
    const cleanOpenAiKey = form.openAiKey.trim();
    const cleanOpenAiModel = form.openAiModel.trim() || DEFAULT_MODELS.OPENAI;
    const cleanGeminiKey = form.geminiKey.trim();
    const cleanGeminiModel = migrateGeminiModelName(form.geminiModel).model;
    const cleanPersonalPref = form.personalPref.trim();
    const cleanVoiceLang = normalizeVoiceLang(form.voiceLang);

    setStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, cleanClientId);
    setStorageItem(STORAGE_KEYS.OPENAI_API_KEY, cleanOpenAiKey);
    setStorageItem(STORAGE_KEYS.OPENAI_MODEL, cleanOpenAiModel);
    setStorageItem(STORAGE_KEYS.GEMINI_API_KEY, cleanGeminiKey);
    setStorageItem(STORAGE_KEYS.GEMINI_MODEL, cleanGeminiModel);
    setStorageItem(STORAGE_KEYS.SELECTED_AI_PROVIDER, form.aiProvider);
    setStorageItem(STORAGE_KEYS.PERSONAL_PREFERENCE, cleanPersonalPref);
    setStorageItem(STORAGE_KEYS.VOICE_INPUT_LANG, cleanVoiceLang);
    setStorageItem(STORAGE_KEYS.BACKGROUND_KEEP_ALIVE, String(form.backgroundKeepAlive));
    setStorageItem(STORAGE_KEYS.AI_FILTERING_ENABLED, String(form.aiFilteringEnabled));

    if (!cleanClientId || (prevStoredClientId && prevStoredClientId !== cleanClientId)) {
        clearSpotifySessionStorage();
    } else if (prevStoredClientId !== cleanClientId) {
        notifySpotifyAuthStateChanged();
    }

    let nextHistory = form.prefHistory;
    if (cleanPersonalPref) {
        nextHistory = [cleanPersonalPref, ...form.prefHistory.filter((h) => h !== cleanPersonalPref)].slice(0, 10);
        setStoredJSON(STORAGE_KEYS.PERSONAL_PREFERENCE_HISTORY, nextHistory);
    }

    return {
        spotifyClientId: cleanClientId,
        openAiKey: cleanOpenAiKey,
        openAiModel: cleanOpenAiModel,
        geminiKey: cleanGeminiKey,
        geminiModel: cleanGeminiModel,
        aiProvider: form.aiProvider,
        personalPref: cleanPersonalPref,
        prefHistory: nextHistory,
        voiceLang: cleanVoiceLang,
        backgroundKeepAlive: form.backgroundKeepAlive,
        aiFilteringEnabled: form.aiFilteringEnabled,
    };
}

function normalizeEditableSettingsFields(state: SettingsFormState) {
    return {
        spotifyClientId: state.spotifyClientId.trim(),
        openAiKey: state.openAiKey.trim(),
        openAiModel: state.openAiModel.trim() || DEFAULT_MODELS.OPENAI,
        geminiKey: state.geminiKey.trim(),
        geminiModel: migrateGeminiModelName(state.geminiModel).model,
        aiProvider: state.aiProvider,
        personalPref: state.personalPref.trim(),
        voiceLang: normalizeVoiceLang(state.voiceLang),
        backgroundKeepAlive: Boolean(state.backgroundKeepAlive),
        aiFilteringEnabled: Boolean(state.aiFilteringEnabled),
    };
}

/**
 * Compares normalized/trimmed editable fields between the last saved settings snapshot
 * and the current form draft to detect unsaved changes accurately.
 */
export function hasUnsavedSettingsChanges(
    saved: SettingsFormState,
    draft: SettingsFormState
): boolean {
    const a = normalizeEditableSettingsFields(saved);
    const b = normalizeEditableSettingsFields(draft);
    return (
        a.spotifyClientId !== b.spotifyClientId ||
        a.openAiKey !== b.openAiKey ||
        a.openAiModel !== b.openAiModel ||
        a.geminiKey !== b.geminiKey ||
        a.geminiModel !== b.geminiModel ||
        a.aiProvider !== b.aiProvider ||
        a.personalPref !== b.personalPref ||
        a.voiceLang !== b.voiceLang ||
        a.backgroundKeepAlive !== b.backgroundKeepAlive ||
        a.aiFilteringEnabled !== b.aiFilteringEnabled
    );
}
