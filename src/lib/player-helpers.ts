import { DJCore } from './dj-core';
import { migrateGeminiModelName } from './ai-models';
import { STORAGE_KEYS, DEFAULT_MODELS, DEFAULTS } from './constants';
import { getStorageItem } from './storage';
import {
    isMobileSpotifyDevice,
    launchSpotifyAppUri,
    selectTargetSpotifyDevice,
} from './spotify-player-client';
import {
    AIProvider,
    ScheduleItem,
    SpotifyApiErrorInfo,
    SpotifyControlResult,
    Track,
} from './types';

export interface SetupStatus {
    hasClientId: boolean;
    hasAiKey: boolean;
}

export interface ResolvedAIConfig {
    provider: AIProvider;
    apiKey: string;
    model: string;
}

export function resolveAIConfigFromStorage(): ResolvedAIConfig | null {
    const rawProvider = getStorageItem(STORAGE_KEYS.SELECTED_AI_PROVIDER, '').trim();
    const openaiKey = getStorageItem(STORAGE_KEYS.OPENAI_API_KEY, '').trim();
    const openaiModel = getStorageItem(STORAGE_KEYS.OPENAI_MODEL, '').trim() || DEFAULT_MODELS.OPENAI;
    const geminiKey = getStorageItem(STORAGE_KEYS.GEMINI_API_KEY, '').trim();
    const geminiModel = migrateGeminiModelName(getStorageItem(STORAGE_KEYS.GEMINI_MODEL, '')).model;

    if (rawProvider === 'gemini') {
        return geminiKey ? { provider: 'gemini', apiKey: geminiKey, model: geminiModel } : null;
    }
    if (rawProvider === 'openai') {
        return openaiKey ? { provider: 'openai', apiKey: openaiKey, model: openaiModel } : null;
    }
    // Fallback when SELECTED_AI_PROVIDER has not been explicitly stored yet
    if (openaiKey) {
        return { provider: 'openai', apiKey: openaiKey, model: openaiModel };
    }
    if (geminiKey) {
        return { provider: 'gemini', apiKey: geminiKey, model: geminiModel };
    }
    return null;
}

export function computeSetupStatus(): SetupStatus {
    const clientId = getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '').trim();
    const aiConfig = resolveAIConfigFromStorage();
    return { hasClientId: Boolean(clientId), hasAiKey: Boolean(aiConfig) };
}

export function shouldShowOnboarding(params: {
    setupStatus: SetupStatus;
    authorized: boolean;
    isAuthPending: boolean;
}): boolean {
    if (!params.setupStatus.hasClientId || !params.setupStatus.hasAiKey) {
        return true;
    }
    if (params.authorized || params.isAuthPending) {
        return false;
    }
    return true;
}

export function applyStoredConfigToDJ(dj: DJCore): void {
    const aiConfig = resolveAIConfigFromStorage();
    if (aiConfig) {
        dj.initAI(aiConfig.provider, aiConfig.apiKey, aiConfig.model);
    } else {
        dj.clearAI();
    }

    const savedFiltering = getStorageItem(STORAGE_KEYS.AI_FILTERING_ENABLED, '');
    const savedPersonalPref = getStorageItem(STORAGE_KEYS.PERSONAL_PREFERENCE, '');
    dj.updateConfig({
        aiFiltering: savedFiltering === '' ? DEFAULTS.AI_FILTERING_ENABLED : savedFiltering === 'true',
        personalPreference: savedPersonalPref,
    });
}

export interface MobileWakeSequenceTarget {
    getDevices: () => Promise<SpotifyApi.UserDevice[]>;
    resume: (options?: { fromMobileWake?: boolean }) => Promise<SpotifyControlResult>;
    getPreferredDeviceId?: () => string | null;
    isMobileWakeRequired?: () => boolean;
}

export interface RunMobileSpotifyWakeOptions {
    dj: MobileWakeSequenceTarget;
    launchUri?: () => boolean;
    shouldAbort?: () => boolean;
    pollDelaysMs?: number[];
    delayFn?: (ms: number) => Promise<void>;
    onDevicesPolled?: (devices: SpotifyApi.UserDevice[]) => void;
    onTerminalStop?: (error?: SpotifyApiErrorInfo) => void;
}

/**
 * Determines whether `pendingMobileWakeTimestampRef` should remain armed after a mobile wake
 * sequence finishes without starting audio. When ContextDJ is hidden (`visibilityState === 'hidden'`),
 * Android/iOS may have throttled or blocked background fetches while Spotify cold-started in foreground,
 * so retaining the timestamp lets `handleVisibilityWakeReturn` finish playback as soon as the user returns.
 */
export function shouldRetainPendingMobileWake(
    started: boolean,
    visibilityState?: string,
    wakeStillRequired: boolean = true
): boolean {
    return !started && wakeStillRequired && visibilityState === 'hidden';
}

/**
 * Fires the platform-appropriate Spotify wake URI (`intent://...package=com.spotify.music...` on Android,
 * `spotify:` on iOS) synchronously at `t = 0ms` (preserving transient browser user activation)
 * to unfreeze / foreground the mobile Spotify app, then polls Connect devices until a mobile
 * target (or explicit preferred device) registers and triggers `dj.resume({ fromMobileWake: true })`.
 */
export async function runMobileSpotifyWakeSequence(
    options: RunMobileSpotifyWakeOptions
): Promise<{ launched: boolean; started: boolean }> {
    const launchFn = options.launchUri ?? (() => launchSpotifyAppUri());
    const delayFn =
        options.delayFn ??
        ((ms: number) =>
            ms <= 0
                ? Promise.resolve()
                : new Promise<void>((resolve) => {
                      setTimeout(resolve, ms);
                  }));
    const delays = options.pollDelaysMs ?? [900, 1200, 1500, 2000, 2500];

    const launched = launchFn();

    for (const waitMs of delays) {
        await delayFn(waitMs);
        if (options.shouldAbort?.()) {
            return { launched, started: false };
        }
        try {
            const freshDevices = await options.dj.getDevices();
            options.onDevicesPolled?.(freshDevices);
            if (options.shouldAbort?.()) {
                return { launched, started: false };
            }
            const controllable = freshDevices.filter(d => Boolean(d && d.id && !d.is_restricted));
            const preferredId = options.dj.getPreferredDeviceId?.() ?? null;
            const hasWakeTarget = controllable.some(
                d => (preferredId && d.id === preferredId) || !d.type || isMobileSpotifyDevice(d)
            );
            if (!hasWakeTarget) {
                continue;
            }
            const res = await options.dj.resume({ fromMobileWake: true });
            if (options.shouldAbort?.()) {
                return { launched, started: false };
            }
            if (res.ok) {
                return { launched, started: true };
            }
            const isNonRetryableError =
                res.error?.category === 'forbidden' ||
                res.error?.category === 'rate_limited' ||
                res.error?.category === 'auth_expired';
            const wakeNoLongerRequired =
                !res.mobileWakeRequired &&
                typeof options.dj.isMobileWakeRequired === 'function' &&
                !options.dj.isMobileWakeRequired();
            if (isNonRetryableError || wakeNoLongerRequired) {
                options.onTerminalStop?.(res.error);
                return { launched, started: false };
            }
        } catch (wakeErr) {
            console.warn('Mobile Spotify wake poll attempt warning:', wakeErr);
        }
    }

    return { launched, started: false };
}

export function isSameTrackDisplay(a: Track | null, b: Track | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
        a.uri === b.uri &&
        a.id === b.id &&
        a.name === b.name &&
        a.vibeTag === b.vibeTag &&
        a.selectionReason === b.selectionReason &&
        a.stage === b.stage &&
        a.energy === b.energy &&
        a.contextName === b.contextName
    );
}

export type CrossTabStorageAction = 'reload_config' | 'sync_schedule' | 'sync_query' | 'ignore';

const CONFIG_AND_AUTH_STORAGE_KEYS = new Set<string>([
    STORAGE_KEYS.SPOTIFY_CLIENT_ID,
    STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN,
    STORAGE_KEYS.SPOTIFY_EXPIRES_AT,
    STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN,
    STORAGE_KEYS.OPENAI_API_KEY,
    STORAGE_KEYS.OPENAI_MODEL,
    STORAGE_KEYS.GEMINI_API_KEY,
    STORAGE_KEYS.GEMINI_MODEL,
    STORAGE_KEYS.SELECTED_AI_PROVIDER,
    STORAGE_KEYS.AI_FILTERING_ENABLED,
    STORAGE_KEYS.PERSONAL_PREFERENCE,
    STORAGE_KEYS.BACKGROUND_KEEP_ALIVE,
]);

export function resolveDisplayedDeviceName(params: {
    playbackState: SpotifyApi.CurrentPlaybackResponse | null;
    devices: SpotifyApi.UserDevice[];
    previousDeviceName: string;
    hasFetchedDevices: boolean;
    preferredDeviceId?: string | null;
    isMobile?: boolean;
}): string {
    const {
        playbackState,
        devices,
        previousDeviceName,
        hasFetchedDevices,
        preferredDeviceId = null,
        isMobile = false,
    } = params;

    if (playbackState && playbackState.device && !playbackState.__optimisticFallback) {
        return playbackState.device.name || '';
    }

    if (devices.length > 0) {
        const activeD = devices.find(d => d.is_active && !d.is_restricted) || devices.find(d => d.is_active);
        if (activeD) {
            return activeD.name || '';
        }
        const targetD = selectTargetSpotifyDevice(devices, {
            preferredDeviceId,
            isMobile,
        });
        if (targetD) {
            return targetD.name || '';
        }
    }

    if (playbackState?.__optimisticFallback || !hasFetchedDevices) {
        return previousDeviceName;
    }

    return '';
}

export function classifyStorageEventAction(key: string | null): CrossTabStorageAction {
    if (key === null || CONFIG_AND_AUTH_STORAGE_KEYS.has(key)) {
        return 'reload_config';
    }
    if (key === STORAGE_KEYS.DJ_SCHEDULE) {
        return 'sync_schedule';
    }
    if (key === STORAGE_KEYS.DJ_LAST_QUERY) {
        return 'sync_query';
    }
    return 'ignore';
}

export function isSameDeviceList(a: SpotifyApi.UserDevice[], b: SpotifyApi.UserDevice[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (
            a[i].id !== b[i].id ||
            a[i].name !== b[i].name ||
            a[i].is_active !== b[i].is_active ||
            a[i].type !== b[i].type ||
            a[i].volume_percent !== b[i].volume_percent
        ) {
            return false;
        }
    }
    return true;
}

const ACTIVE_BUSY_STATUS_PREFIXES = [
    '🤖 AI is thinking',
    '📸 Analyzing image',
    '🤖 AI Filtering',
    '🔎 Curating',
    '🔎 Searching',
    '🔎 Finishing preload',
] as const;

/**
 * Returns true ONLY while active AI/curation/search/preload phases (or explicit UI submission / image analysis)
 * are running. Never locks UI controls on `'▶️ Starting playback...'` or terminal error/warning statuses.
 */
export function isDJBusyStatus(
    status: string,
    options?: { isSubmitting?: boolean; isAnalyzingImage?: boolean }
): boolean {
    if (options?.isSubmitting || options?.isAnalyzingImage) {
        return true;
    }
    const normalized = typeof status === 'string' ? status.trim() : '';
    if (!normalized) {
        return false;
    }
    return ACTIVE_BUSY_STATUS_PREFIXES.some(prefix => normalized.startsWith(prefix));
}

/**
 * Formats share text for X (Twitter) / Web Share API with normalized whitespace
 * and 80-character context truncation.
 */
export function formatShareText(track: Track, currentQuery: string | null): string {
    const artistName =
        (track.artists || [])
            .map(a => a.name)
            .filter(Boolean)
            .join(', ') || 'Unknown Artist';

    const cleanedQuery = (currentQuery || '').replace(/\s+/g, ' ').trim();
    const truncatedContext =
        cleanedQuery.length > 80
            ? `${cleanedQuery.substring(0, 80)}...`
            : cleanedQuery;
    const contextText = truncatedContext ? `"${truncatedContext}"` : 'Freestyle';

    return `🎵 ${track.name} / ${artistName}\n🧠 Context: ${contextText}\n#ContextDJ`
        .replace(/ +/g, ' ')
        .trim();
}

/**
 * Resolves the recall prompt text when a user clicks a schedule block:
 * Priority: `queries` > `query` > `userRequest` > `''`.
 */
export function formatScheduleRecallText(item: ScheduleItem): string {
    if (Array.isArray(item.queries) && item.queries.length > 0) {
        const joined = item.queries.map(q => q.trim()).filter(Boolean).join(', ');
        if (joined) {
            return joined;
        }
    }
    if (item.query && item.query.trim()) {
        return item.query.trim();
    }
    return item.userRequest?.trim() || '';
}
