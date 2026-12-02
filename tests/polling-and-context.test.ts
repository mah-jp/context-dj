import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DJCore } from '../src/lib/dj-core';
import {
    isSameTrackDisplay,
    isSameDeviceList,
    resolveAIConfigFromStorage,
    computeSetupStatus,
    shouldShowOnboarding,
    applyStoredConfigToDJ,
    classifyStorageEventAction,
    resolveDisplayedDeviceName,
    runMobileSpotifyWakeSequence,
    shouldRetainPendingMobileWake,
    runPlayerConfigReload,
} from '../src/context/PlayerContext';
import {
    SPOTIFY_ANDROID_WAKE_INTENT_URI,
    SpotifyPlayerClient,
} from '../src/lib/spotify-player-client';
import { classifySpeechRecognitionError, createVoiceInputController } from '../src/hooks/useVoiceInput';
import { validateVisionImageFile, MAX_VISION_IMAGE_BYTES } from '../src/hooks/useVisionInput';
import { DEFAULT_MODELS, DEFAULTS, STORAGE_KEYS } from '../src/lib/constants';
import { computeNextUIPollDelay, createDJPollingController } from '../src/hooks/useDJPollingLoops';
import { SpotifyAuth } from '../src/lib/spotify-auth';
import {
    SPOTIFY_AUTH_SYNC_EVENT,
    applySettingsStorageEvent,
    hasStoredSpotifyTokens,
    normalizeVoiceLang,
    persistSettingsFormState,
    readSettingsFormStateFromStorage,
    subscribeSpotifySessionStore,
} from '../src/lib/settings-sync';
import { ISpeechRecognition, SpeechRecognitionEvent, SpotifyApiErrorInfo, Track } from '../src/lib/types';

function makeTrack(overrides: {
    id: string;
    name: string;
    uri: string;
    artistName: string;
    vibeTag?: string;
    selectionReason?: string;
    stage?: 'intro' | 'build' | 'peak' | 'outro';
}): Track {
    return {
        id: overrides.id,
        name: overrides.name,
        uri: overrides.uri,
        artists: [{ name: overrides.artistName } as SpotifyApi.ArtistObjectSimplified],
        album: {} as SpotifyApi.AlbumObjectSimplified,
        vibeTag: overrides.vibeTag,
        selectionReason: overrides.selectionReason,
        stage: overrides.stage,
        type: 'track',
    } as unknown as Track;
}

describe('Context, DJCore Subscriptions, and Polling Loop Controller', () => {
    let store: Record<string, string> = {};
    let originalFetch: typeof globalThis.fetch;

    beforeEach(() => {
        store = {};
        originalFetch = globalThis.fetch;
        const localStorageMock = {
            getItem: (key: string) => store[key] ?? null,
            setItem: (key: string, value: string) => { store[key] = String(value); },
            removeItem: (key: string) => { delete store[key]; },
            clear: () => { store = {}; },
        };
        const g = globalThis as Record<string, unknown>;
        g.window = {
            localStorage: localStorageMock,
            addEventListener: () => {},
            removeEventListener: () => {},
        };
        g.localStorage = localStorageMock;
        g.document = {
            visibilityState: 'visible',
            addEventListener: () => {},
            removeEventListener: () => {},
        };
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    it('propagates 403/404/429 Spotify transport errors from SpotifyPlayerClient through DJCore to UI error callbacks and process logs without firing state listeners on log append', async () => {
        const dj = new DJCore('fake_token');
        const receivedErrors: { msg: string; info?: SpotifyApiErrorInfo }[] = [];
        const logSnapshots: string[][] = [];
        let stateListenerCalls = 0;

        dj.setErrorCallback((msg, info) => {
            receivedErrors.push({ msg, info });
        });
        const unsubState = dj.subscribe(() => {
            stateListenerCalls++;
        });
        const unsubLogs = dj.subscribeLogs((logs) => {
            logSnapshots.push(logs);
        });

        globalThis.fetch = (async () => ({
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            headers: { get: () => null },
            text: async () => 'Player command failed: Premium required',
        } as unknown as Response)) as typeof fetch;

        const res = await dj.next();
        assert.strictEqual(res.ok, false);
        assert.strictEqual(receivedErrors.length, 1);
        assert.strictEqual(receivedErrors[0].info?.category, 'forbidden');
        assert.strictEqual(receivedErrors[0].info?.status, 403);
        assert.ok(receivedErrors[0].msg.includes('403'));

        // Log listener was notified reactively without polling, and stateListeners were NOT spammed by addLog
        assert.ok(logSnapshots.length >= 1);
        assert.ok(logSnapshots[logSnapshots.length - 1][0].includes('Spotify API [403]'));
        assert.strictEqual(stateListenerCalls, 0);

        unsubState();
        unsubLogs();
    });

    it('restores schedule from localStorage, preserves currentThought in schedule gaps, and notifies state subscribers when schedule is modified', () => {
        store['dj_schedule'] = JSON.stringify([
            { start: '00:01', end: '00:02', query: 'morning coffee', thought: 'Start fresh' },
            { start: '23:58', end: '23:59', query: 'afternoon groove', thought: 'Keep moving' },
        ]);

        const dj = new DJCore('fake_token');
        assert.strictEqual(dj.getSchedule().length, 2);
        // Even in schedule gaps, getDJStatus() falls back to getEffectiveItemForPlayback() so currentThought is preserved
        assert.ok(dj.getDJStatus().currentThought !== null);

        const snapshots: number[] = [];
        const unsub = dj.subscribe((snap) => {
            snapshots.push(snap.schedule.length);
        });

        dj.removeScheduleItem(0, true);
        assert.strictEqual(dj.getSchedule().length, 1);
        assert.strictEqual(snapshots[0], 1);

        const persisted = JSON.parse(store['dj_schedule']);
        assert.strictEqual(persisted.length, 1);
        assert.strictEqual(persisted[0].query, 'afternoon groove');

        unsub();
    });

    it('isSameTrackDisplay and isSameDeviceList accurately compare display fields to prevent redundant Context re-renders', () => {
        const t1 = makeTrack({
            id: '1',
            uri: 'spotify:track:1',
            name: 'Song A',
            artistName: 'Artist A',
            vibeTag: '#Chill',
            selectionReason: 'Great vibe',
            stage: 'intro',
        });
        const t2 = makeTrack({
            id: '1',
            uri: 'spotify:track:1',
            name: 'Song A',
            artistName: 'Artist A',
            vibeTag: '#Chill',
            selectionReason: 'Great vibe',
            stage: 'intro',
        });
        const t3DifferentReason = makeTrack({
            id: '1',
            uri: 'spotify:track:1',
            name: 'Song A',
            artistName: 'Artist A',
            vibeTag: '#Chill',
            selectionReason: 'Updated reason',
            stage: 'intro',
        });

        assert.strictEqual(isSameTrackDisplay(null, null), true);
        assert.strictEqual(isSameTrackDisplay(t1, null), false);
        assert.strictEqual(isSameTrackDisplay(t1, t2), true);
        assert.strictEqual(isSameTrackDisplay(t1, t3DifferentReason), false);

        const d1 = [{ id: 'dev1', name: 'Speaker', is_active: true, type: 'Speaker', volume_percent: 50 }] as SpotifyApi.UserDevice[];
        const d2 = [{ id: 'dev1', name: 'Speaker', is_active: true, type: 'Speaker', volume_percent: 50 }] as SpotifyApi.UserDevice[];
        const d3 = [{ id: 'dev1', name: 'Speaker', is_active: false, type: 'Speaker', volume_percent: 50 }] as SpotifyApi.UserDevice[];
        assert.strictEqual(isSameDeviceList(d1, d2), true);
        assert.strictEqual(isSameDeviceList(d1, d3), false);
    });

    it('computeNextUIPollDelay switches to fast interval when track has < 10s remaining and handles progress_ms === 0', () => {
        const startOfShortTrack = {
            is_playing: true,
            progress_ms: 0,
            item: { duration_ms: 8000 },
        } as unknown as SpotifyApi.CurrentPlaybackResponse;

        const normalPlayback = {
            is_playing: true,
            progress_ms: 60000,
            item: { duration_ms: 180000 },
        } as unknown as SpotifyApi.CurrentPlaybackResponse;

        const nearEndPlayback = {
            is_playing: true,
            progress_ms: 175000,
            item: { duration_ms: 180000 },
        } as unknown as SpotifyApi.CurrentPlaybackResponse;

        assert.strictEqual(computeNextUIPollDelay(startOfShortTrack, 3000, 1000), 1000);
        assert.strictEqual(computeNextUIPollDelay(normalPlayback, 3000, 1000), 3000);
        assert.strictEqual(computeNextUIPollDelay(nearEndPlayback, 3000, 1000), 1000);
        assert.strictEqual(computeNextUIPollDelay(null, 3000, 1000), 3000);
    });

    it('createDJPollingController handles UI sync, background suspension, foreground resume, DJ loop error forwarding, and token refresh cooldown/expiry', async () => {
        const dj = new DJCore('fake_token');
        let djLoopCalls = 0;
        const syncCalls: { forceAll?: boolean }[] = [];
        const errors: string[] = [];
        let authExpiredCalls = 0;
        let refreshCalls = 0;

        const origRefresh = SpotifyAuth.refreshToken;
        SpotifyAuth.refreshToken = async () => {
            refreshCalls++;
            return null;
        };

        store['spotify_client_id'] = 'client_123';
        store['spotify_expires_at'] = String(Date.now() - 1000); // Already expired

        dj.processDJLoop = async () => {
            djLoopCalls++;
            if (djLoopCalls === 2) {
                throw new Error('Simulated DJ background loop error');
            }
        };

        const controller = createDJPollingController({
            djCore: dj,
            syncUIState: async (opts) => {
                syncCalls.push(opts || {});
                return null;
            },
            onError: (msg) => errors.push(msg),
            onAuthExpired: () => { authExpiredCalls++; },
            uiPollIntervalMs: 50,
            djLoopIntervalMs: 50,
            tokenRefreshCooldownMs: 60_000,
        });

        try {
            // 1. Run UI loop when visible -> triggers syncUIState and checkAndRefreshToken
            await controller.runUILoop();
            assert.strictEqual(syncCalls.length, 1);
            assert.strictEqual(refreshCalls, 1);
            assert.strictEqual(authExpiredCalls, 1);

            // 2. Subsequent checkAndRefreshToken within cooldown window is throttled
            await controller.checkAndRefreshToken();
            assert.strictEqual(refreshCalls, 1);

            // 3. When document is hidden, UI loop skips syncing
            (globalThis as unknown as { document: { visibilityState: string } }).document.visibilityState = 'hidden';
            await controller.runUILoop();
            assert.strictEqual(syncCalls.length, 1);

            // 4. Returning to foreground triggers immediate forceAll sync
            (globalThis as unknown as { document: { visibilityState: string } }).document.visibilityState = 'visible';
            controller.handleVisibilityChange();
            await new Promise(r => setTimeout(r, 10));
            assert.strictEqual(syncCalls.some(c => c.forceAll === true), true);

            // 5. Error in DJ loop is forwarded to onError callback
            await controller.runDJLoop();
            assert.ok(errors.includes('Simulated DJ background loop error'));
        } finally {
            controller.stop();
            SpotifyAuth.refreshToken = origRefresh;
        }
    });

    it('unifies AI provider/key resolution across computeSetupStatus and applyStoredConfigToDJ and clears stale AI on key removal', async () => {
        const dj = new DJCore('fake_token');

        // 1. Legacy fallback when SELECTED_AI_PROVIDER is not yet stored -> picks Gemini key & default model
        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = '  cid_123  ';
        store[STORAGE_KEYS.GEMINI_API_KEY] = '  AIza_test  ';
        store[STORAGE_KEYS.GEMINI_MODEL] = '   ';
        const resolvedLegacy = resolveAIConfigFromStorage();
        assert.deepStrictEqual(resolvedLegacy, {
            provider: 'gemini',
            apiKey: 'AIza_test',
            model: DEFAULT_MODELS.GEMINI,
        });
        assert.deepStrictEqual(computeSetupStatus(), { hasClientId: true, hasAiKey: true });
        applyStoredConfigToDJ(dj);

        // 2. User explicitly switches provider to 'openai' without setting OPENAI_API_KEY ->
        // BOTH computeSetupStatus and applyStoredConfigToDJ agree AI is unconfigured, and dj.clearAI() removes stale client!
        store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'openai';
        assert.strictEqual(resolveAIConfigFromStorage(), null);
        assert.deepStrictEqual(computeSetupStatus(), { hasClientId: true, hasAiKey: false });
        applyStoredConfigToDJ(dj);
        await assert.rejects(
            async () => dj.createSchedule('play jazz'),
            /AI not initialized/
        );
    });

    it('derives shouldShowOnboarding across all 3 setup checklist steps without reload flash', () => {
        // Step 1 incomplete (no Client ID)
        assert.strictEqual(
            shouldShowOnboarding({ setupStatus: { hasClientId: false, hasAiKey: false }, authorized: false, isAuthPending: false }),
            true
        );

        // Step 1 complete, Step 2 incomplete (missing AI key) -> must keep Onboarding visible even if authorized
        assert.strictEqual(
            shouldShowOnboarding({ setupStatus: { hasClientId: true, hasAiKey: false }, authorized: true, isAuthPending: false }),
            true
        );

        // Step 1 & 2 complete, Step 3 incomplete (not logged in, no pending token refresh) -> must show Onboarding Step 3 Login!
        assert.strictEqual(
            shouldShowOnboarding({ setupStatus: { hasClientId: true, hasAiKey: true }, authorized: false, isAuthPending: false }),
            true
        );

        // Step 1 & 2 complete, token refresh or OAuth callback in flight -> suppress Onboarding flash!
        assert.strictEqual(
            shouldShowOnboarding({ setupStatus: { hasClientId: true, hasAiKey: true }, authorized: false, isAuthPending: true }),
            false
        );

        // All 3 steps complete -> show main Queue UI
        assert.strictEqual(
            shouldShowOnboarding({ setupStatus: { hasClientId: true, hasAiKey: true }, authorized: true, isAuthPending: false }),
            false
        );
    });

    it('classifies Web Speech API errors into concrete bilingual hints and ignores benign aborts', () => {
        assert.strictEqual(classifySpeechRecognitionError(undefined), null);
        assert.strictEqual(classifySpeechRecognitionError('no-speech'), null);
        assert.strictEqual(classifySpeechRecognitionError('aborted'), null);

        assert.match(classifySpeechRecognitionError('not-allowed') || '', /マイクへのアクセスが拒否/);
        assert.match(classifySpeechRecognitionError('service-not-allowed') || '', /Microphone access was denied/);
        assert.match(classifySpeechRecognitionError('audio-capture') || '', /マイクが見つかりません/);
        assert.match(classifySpeechRecognitionError('network') || '', /ネットワークエラー/);
        assert.match(classifySpeechRecognitionError('language-not-supported') || '', /サポートされていません/);
        assert.match(classifySpeechRecognitionError('bad-grammar') || '', /bad-grammar/);
    });

    it('classifies cross-tab localStorage events into reload_config, sync_schedule, sync_query, or ignore', () => {
        // localStorage.clear() emits key === null -> must reload config & auth state
        assert.strictEqual(classifyStorageEventAction(null), 'reload_config');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN), 'reload_config');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.SPOTIFY_CLIENT_ID), 'reload_config');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.OPENAI_API_KEY), 'reload_config');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.GEMINI_API_KEY), 'reload_config');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.SELECTED_AI_PROVIDER), 'reload_config');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.BACKGROUND_KEEP_ALIVE), 'reload_config');

        // Schedule and query updates from sibling tabs
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.DJ_SCHEDULE), 'sync_schedule');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.DJ_LAST_QUERY), 'sync_query');

        // UI-local or transient keys should not trigger full config reload in PlayerContext
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.PROMPT_HISTORY), 'ignore');
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.SHOW_NOTES), 'ignore');
        assert.strictEqual(classifyStorageEventAction('unrelated_third_party_key'), 'ignore');
    });

    it('validates Vision API image files for MIME support, extension fallback, empty files, and 20MB ceiling', () => {
        // Supported formats & image/jpg normalization
        assert.deepStrictEqual(
            validateVisionImageFile({ type: 'image/jpeg', size: 512_000, name: 'photo.jpg' }),
            { ok: true, normalizedMimeType: 'image/jpeg' }
        );
        assert.deepStrictEqual(
            validateVisionImageFile({ type: 'IMAGE/JPG', size: 1024, name: 'cam.JPG' }),
            { ok: true, normalizedMimeType: 'image/jpeg' }
        );
        assert.deepStrictEqual(
            validateVisionImageFile({ type: 'image/png', size: 2048, name: 'shot.png' }),
            { ok: true, normalizedMimeType: 'image/png' }
        );
        assert.deepStrictEqual(
            validateVisionImageFile({ type: 'image/webp', size: 4096, name: 'scene.webp' }),
            { ok: true, normalizedMimeType: 'image/webp' }
        );
        assert.deepStrictEqual(
            validateVisionImageFile({ type: 'image/gif', size: 4096, name: 'anim.gif' }),
            { ok: true, normalizedMimeType: 'image/gif' }
        );

        // Fallback to file extension when browser provides empty MIME type
        assert.deepStrictEqual(
            validateVisionImageFile({ type: '', size: 12_000, name: 'camera_upload.jpeg' }),
            { ok: true, normalizedMimeType: 'image/jpeg' }
        );

        // Empty file rejected
        const emptyRes = validateVisionImageFile({ type: 'image/png', size: 0, name: 'empty.png' });
        assert.strictEqual(emptyRes.ok, false);
        assert.match(emptyRes.errorMessage || '', /empty|空/);

        // > 20MB rejected with concrete MB display
        const hugeRes = validateVisionImageFile({
            type: 'image/jpeg',
            size: MAX_VISION_IMAGE_BYTES + 2 * 1024 * 1024,
            name: 'raw.jpg',
        });
        assert.strictEqual(hugeRes.ok, false);
        assert.match(hugeRes.errorMessage || '', /22\.0MB/);
        assert.match(hugeRes.errorMessage || '', /20MB/);

        // Unsupported image formats (HEIC, SVG) rejected with format hint
        const heicRes = validateVisionImageFile({ type: 'image/heic', size: 500_000, name: 'IMG_0001.HEIC' });
        assert.strictEqual(heicRes.ok, false);
        assert.match(heicRes.errorMessage || '', /image\/heic/);
        assert.match(heicRes.errorMessage || '', /JPEG, PNG, WebP, or GIF/);

        const heicNoMimeRes = validateVisionImageFile({ type: '', size: 500_000, name: 'IMG_0002.heic' });
        assert.strictEqual(heicNoMimeRes.ok, false);
        assert.match(heicNoMimeRes.errorMessage || '', /\.heic/);

        const svgRes = validateVisionImageFile({ type: 'image/svg+xml', size: 1000, name: 'icon.svg' });
        assert.strictEqual(svgRes.ok, false);
        assert.match(svgRes.errorMessage || '', /image\/svg\+xml/);

        // Non-image file rejected
        const pdfRes = validateVisionImageFile({ type: 'application/pdf', size: 10_000, name: 'doc.pdf' });
        assert.strictEqual(pdfRes.ok, false);
        assert.match(pdfRes.errorMessage || '', /画像ファイルを選択/);
    });

    it('synchronizes Settings Spotify session status across other-tab storage events and same-tab logout/refresh', () => {
        const listeners = new Map<string, Set<(ev?: unknown) => void>>();
        const g = globalThis as Record<string, unknown>;
        g.window = {
            localStorage: g.localStorage,
            addEventListener: (type: string, fn: (ev?: unknown) => void) => {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type)!.add(fn);
            },
            removeEventListener: (type: string, fn: (ev?: unknown) => void) => {
                listeners.get(type)?.delete(fn);
            },
            dispatchEvent: (ev: Event) => {
                listeners.get(ev.type)?.forEach((fn) => fn(ev));
                return true;
            },
        };

        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_1';
        store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = 'tok_1';
        store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN] = 'ref_1';
        assert.strictEqual(hasStoredSpotifyTokens(), true);

        let storeChangeCount = 0;
        const unsubscribe = subscribeSpotifySessionStore(() => {
            storeChangeCount++;
        });

        // 1. Unrelated storage event in another tab does NOT trigger session store notification
        listeners.get('storage')?.forEach((fn) => fn({ key: STORAGE_KEYS.DJ_LAST_QUERY }));
        assert.strictEqual(storeChangeCount, 0);

        // 2. Another tab logs out (removes access & refresh tokens) -> fires notification & snapshot becomes false
        delete store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN];
        delete store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN];
        listeners.get('storage')?.forEach((fn) => fn({ key: STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN }));
        assert.strictEqual(storeChangeCount, 1);
        assert.strictEqual(hasStoredSpotifyTokens(), false);

        // 3. Another tab logs in (sets refresh token) -> snapshot becomes true
        store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN] = 'ref_2';
        listeners.get('storage')?.forEach((fn) => fn({ key: STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN }));
        assert.strictEqual(storeChangeCount, 2);
        assert.strictEqual(hasStoredSpotifyTokens(), true);

        // 4. Another tab clears SPOTIFY_CLIENT_ID -> fires notification & snapshot becomes false even if stale refresh token remains
        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = '';
        listeners.get('storage')?.forEach((fn) => fn({ key: STORAGE_KEYS.SPOTIFY_CLIENT_ID }));
        assert.strictEqual(storeChangeCount, 3);
        assert.strictEqual(hasStoredSpotifyTokens(), false);

        // 5. Same-tab persistSettingsFormState invalidates OAuth tokens when Client ID is cleared or changed to another app ID
        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_1';
        store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = 'tok_2';
        store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN] = 'ref_2';
        assert.strictEqual(hasStoredSpotifyTokens(), true);

        const baseForm = readSettingsFormStateFromStorage('ja-JP');
        persistSettingsFormState({ ...baseForm, spotifyClientId: '  cid_2  ' });
        assert.strictEqual(store[STORAGE_KEYS.SPOTIFY_CLIENT_ID], 'cid_2');
        assert.strictEqual(store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN], undefined);
        assert.strictEqual(store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN], undefined);
        assert.strictEqual(hasStoredSpotifyTokens(), false);
        assert.strictEqual(storeChangeCount, 4);

        store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = 'tok_3';
        assert.strictEqual(hasStoredSpotifyTokens(), true);
        persistSettingsFormState({ ...readSettingsFormStateFromStorage('ja-JP'), spotifyClientId: '   ' });
        assert.strictEqual(store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN], undefined);
        assert.strictEqual(hasStoredSpotifyTokens(), false);
        assert.strictEqual(storeChangeCount, 5);

        // 6. Same-tab SpotifyAuth.logout() dispatches SPOTIFY_AUTH_SYNC_EVENT -> snapshot becomes false immediately
        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_2';
        store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = 'tok_4';
        assert.strictEqual(hasStoredSpotifyTokens(), true);
        SpotifyAuth.logout();
        assert.strictEqual(storeChangeCount, 6);
        assert.strictEqual(hasStoredSpotifyTokens(), false);
        assert.strictEqual(listeners.get(SPOTIFY_AUTH_SYNC_EVENT)?.size, 1);

        unsubscribe();
        assert.strictEqual(listeners.get(SPOTIFY_AUTH_SYNC_EVENT)?.size, 0);
    });

    it('synchronizes Settings form fields across cross-tab storage changes without clobbering unrelated unsaved edits', () => {
        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_initial';
        store[STORAGE_KEYS.GEMINI_API_KEY] = 'AIza_initial';

        const initial = readSettingsFormStateFromStorage('en-US');
        assert.strictEqual(initial.spotifyClientId, 'cid_initial');
        assert.strictEqual(initial.aiProvider, 'gemini');
        assert.strictEqual(initial.openAiModel, DEFAULT_MODELS.OPENAI);
        assert.strictEqual(initial.geminiModel, DEFAULT_MODELS.GEMINI);
        assert.strictEqual(initial.voiceLang, 'en-US');
        assert.strictEqual(initial.aiFilteringEnabled, DEFAULTS.AI_FILTERING_ENABLED);

        // Simulate user typing unsaved text into personalPref on /settings
        const withUnsavedDraft = { ...initial, personalPref: 'unsaved draft in progress' };

        // 1. Background playback storage updates in another tab leave form state reference untouched
        const afterPlaybackKey = applySettingsStorageEvent(withUnsavedDraft, STORAGE_KEYS.DJ_CURRENT_PLAYING_TRACK, 'en-US');
        assert.strictEqual(afterPlaybackKey, withUnsavedDraft);

        // 2. Another tab updates OPENAI_API_KEY and SELECTED_AI_PROVIDER -> updates those fields while preserving unsaved personalPref!
        store[STORAGE_KEYS.OPENAI_API_KEY] = 'sk_new_key';
        store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'openai';
        store[STORAGE_KEYS.AI_FILTERING_ENABLED] = 'false';
        let synced = applySettingsStorageEvent(withUnsavedDraft, STORAGE_KEYS.OPENAI_API_KEY, 'en-US');
        synced = applySettingsStorageEvent(synced, STORAGE_KEYS.SELECTED_AI_PROVIDER, 'en-US');
        synced = applySettingsStorageEvent(synced, STORAGE_KEYS.AI_FILTERING_ENABLED, 'en-US');
        assert.strictEqual(synced.openAiKey, 'sk_new_key');
        assert.strictEqual(synced.aiProvider, 'openai');
        assert.strictEqual(synced.aiFilteringEnabled, false);
        assert.strictEqual(synced.personalPref, 'unsaved draft in progress');

        // 3. Another tab calls localStorage.clear() (key === null) -> resets all settings cleanly to storage defaults
        store = {};
        const afterClear = applySettingsStorageEvent(synced, null, 'ja-JP');
        assert.strictEqual(afterClear.spotifyClientId, '');
        assert.strictEqual(afterClear.openAiKey, '');
        assert.strictEqual(afterClear.geminiKey, '');
        assert.strictEqual(afterClear.aiProvider, DEFAULTS.AI_PROVIDER);
        assert.strictEqual(afterClear.personalPref, '');
        assert.strictEqual(afterClear.voiceLang, 'ja-JP');
        assert.strictEqual(afterClear.aiFilteringEnabled, DEFAULTS.AI_FILTERING_ENABLED);

        // 4. Short/regional/unsupported browser locales normalize cleanly to supported <select> option values
        assert.strictEqual(normalizeVoiceLang('ja'), 'ja-JP');
        assert.strictEqual(normalizeVoiceLang('en'), 'en-US');
        assert.strictEqual(normalizeVoiceLang('en-gb'), 'en-GB');
        assert.strictEqual(normalizeVoiceLang('zh-TW'), 'zh-CN');
        assert.strictEqual(normalizeVoiceLang('pt-BR'), 'ja-JP');
        assert.strictEqual(normalizeVoiceLang(''), 'ja-JP');
    });

    it('createDJPollingController notifies DJCore on foreground return, queues pendingForegroundDJRun when DJ loop is in flight, and syncs UI when DJ loop starts playback', async () => {
        const dj = new DJCore('fake_token');
        let foregroundNotified = 0;
        let simulatedPlayTime = 0;
        let djLoopRunCount = 0;
        let resolveFirstDJRun!: () => void;
        const firstDJRunBlocked = new Promise<void>((r) => {
            resolveFirstDJRun = r;
        });
        const syncCalls: { forceAll?: boolean }[] = [];

        dj.notifyForegrounded = () => {
            foregroundNotified++;
        };
        dj.getLastPlayTime = () => simulatedPlayTime;
        dj.processDJLoop = async () => {
            djLoopRunCount++;
            if (djLoopRunCount === 1) {
                await firstDJRunBlocked;
            } else {
                simulatedPlayTime = 5000;
            }
        };

        const controller = createDJPollingController({
            djCore: dj,
            syncUIState: async (opts) => {
                syncCalls.push(opts || {});
                return null;
            },
            onError: () => {},
            uiPollIntervalMs: 500,
            djLoopIntervalMs: 500,
        });

        try {
            // Start an in-flight DJ loop while tab is hidden, then bring tab to foreground
            (globalThis as unknown as { document: { visibilityState: string } }).document.visibilityState = 'hidden';
            const inFlightPromise = controller.runDJLoop();

            (globalThis as unknown as { document: { visibilityState: string } }).document.visibilityState = 'visible';
            controller.handleVisibilityChange();
            assert.strictEqual(foregroundNotified, 1);

            // Release first DJ loop -> queued pendingForegroundDJRun executes immediately and advances playTime -> triggers forceAll UI sync!
            resolveFirstDJRun();
            await inFlightPromise;
            await new Promise((r) => setTimeout(r, 25));

            assert.strictEqual(djLoopRunCount, 2);
            assert.ok(syncCalls.filter((c) => c.forceAll === true).length >= 2);
        } finally {
            controller.stop();
        }
    });

    it('runMobileSpotifyWakeSequence fires launchUri synchronously at t=0ms before awaiting, retries until device wakes, honors shouldAbort, and never loops URI launches', async () => {
        const callOrder: string[] = [];
        let pollNum = 0;
        let resumeCalls = 0;

        // 1. Synchronous t=0ms URI launch before first await, empty `[]` on poll #1 while Spotify boots,
        //    then Smartphone appears on poll #2 and `resume({ fromMobileWake: true })` succeeds!
        const wakePromise = runMobileSpotifyWakeSequence({
            dj: {
                getDevices: async () => {
                    pollNum++;
                    callOrder.push(`getDevices_${pollNum}`);
                    if (pollNum === 1) {
                        return [];
                    }
                    return [
                        {
                            id: 'pixel_10_pro_xl',
                            name: 'Pixel 10 Pro XL',
                            type: 'Smartphone',
                            is_active: false,
                            is_restricted: false,
                        } as SpotifyApi.UserDevice,
                    ];
                },
                resume: async (opts) => {
                    resumeCalls++;
                    callOrder.push(`resume_${Boolean(opts?.fromMobileWake)}`);
                    return { ok: true, status: 204 };
                },
            },
            launchUri: () => {
                callOrder.push('launchUri_sync');
                return true;
            },
            pollDelaysMs: [10, 20, 30],
            delayFn: async (ms) => {
                callOrder.push(`delay_${ms}`);
            },
        });

        // Verify `launchUri_sync` already ran synchronously BEFORE `wakePromise` is even awaited!
        assert.strictEqual(callOrder[0], 'launchUri_sync');

        const wakeResult = await wakePromise;
        assert.deepStrictEqual(wakeResult, { launched: true, started: true });
        assert.strictEqual(resumeCalls, 1);
        assert.deepStrictEqual(callOrder, [
            'launchUri_sync',
            'delay_10',
            'getDevices_1',
            'delay_20',
            'getDevices_2',
            'resume_true',
        ]);

        // 2. Bounded exhaustion + single URI launch (zero infinite app-switch loop) + shouldAbort cancellation
        let launchCount = 0;
        const exhausted = await runMobileSpotifyWakeSequence({
            dj: {
                getDevices: async () => [
                    { id: 'phone_1', name: 'Phone', type: 'Smartphone', is_active: false, is_restricted: false } as SpotifyApi.UserDevice,
                ],
                resume: async () => ({ ok: false, mobileWakeRequired: true }),
            },
            launchUri: () => {
                launchCount++;
                return true;
            },
            pollDelaysMs: [0, 0, 0],
            delayFn: async () => {},
        });
        assert.deepStrictEqual(exhausted, { launched: true, started: false });
        assert.strictEqual(launchCount, 1);

        let abortedResumeCalls = 0;
        const aborted = await runMobileSpotifyWakeSequence({
            dj: {
                getDevices: async () => [
                    { id: 'phone_1', name: 'Phone', type: 'Smartphone', is_active: false, is_restricted: false } as SpotifyApi.UserDevice,
                ],
                resume: async () => {
                    abortedResumeCalls++;
                    return { ok: true };
                },
            },
            launchUri: () => true,
            shouldAbort: () => true,
            pollDelaysMs: [0, 0],
            delayFn: async () => {},
        });
        assert.deepStrictEqual(aborted, { launched: true, started: false });
        assert.strictEqual(abortedResumeCalls, 0);

        // 3. Never hijacks an online Desktop `Computer` or `Speaker` on polls #1/#2 while the phone's
        //    Spotify app is still cold-booting; waits until `Smartphone` registers on poll #3!
        let multiDevicePoll = 0;
        const deviceAtResumeTime: string[] = [];
        const nonHijackResult = await runMobileSpotifyWakeSequence({
            dj: {
                getDevices: async () => {
                    multiDevicePoll++;
                    if (multiDevicePoll < 3) {
                        return [
                            { id: 'home_pc', name: 'Home PC', type: 'Computer', is_active: false, is_restricted: false } as SpotifyApi.UserDevice,
                            { id: 'living_sonos', name: 'Sonos', type: 'Speaker', is_active: false, is_restricted: false } as SpotifyApi.UserDevice,
                        ];
                    }
                    return [
                        { id: 'home_pc', name: 'Home PC', type: 'Computer', is_active: false, is_restricted: false } as SpotifyApi.UserDevice,
                        { id: 'pixel_10_pro_xl', name: 'Pixel 10 Pro XL', type: 'Smartphone', is_active: false, is_restricted: false } as SpotifyApi.UserDevice,
                    ];
                },
                resume: async () => {
                    deviceAtResumeTime.push(`poll_${multiDevicePoll}`);
                    return { ok: true, status: 204 };
                },
            },
            launchUri: () => true,
            pollDelaysMs: [0, 0, 0, 0],
            delayFn: async () => {},
        });
        assert.deepStrictEqual(nonHijackResult, { launched: true, started: true });
        assert.deepStrictEqual(deviceAtResumeTime, ['poll_3']);

        // 4. Default `runMobileSpotifyWakeSequence` launches Android `intent://...package=com.spotify.music...`
        //    on Android WebAPK and `shouldRetainPendingMobileWake` keeps foreground-return recovery armed when hidden
        const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
        const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
        const launchedHrefs: string[] = [];
        try {
            Object.defineProperty(globalThis, 'navigator', {
                value: {
                    userAgent:
                        'Mozilla/5.0 (Linux; Android 17; Pixel 10 Pro XL) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36',
                },
                configurable: true,
                writable: true,
            });
            Object.defineProperty(globalThis, 'document', {
                value: {
                    visibilityState: 'hidden',
                    body: {
                        appendChild(node: { parentNode: unknown }) {
                            node.parentNode = this;
                        },
                        removeChild(node: { parentNode: unknown }) {
                            node.parentNode = null;
                        },
                    },
                    createElement() {
                        return {
                            href: '',
                            rel: '',
                            style: { display: '' },
                            parentNode: null as unknown,
                            click() {
                                launchedHrefs.push(this.href);
                            },
                        };
                    },
                },
                configurable: true,
                writable: true,
            });

            const hiddenWake = await runMobileSpotifyWakeSequence({
                dj: {
                    getDevices: async () => [],
                    resume: async () => ({ ok: false }),
                },
                pollDelaysMs: [0],
                delayFn: async () => {},
            });
            assert.deepStrictEqual(hiddenWake, { launched: true, started: false });
            assert.deepStrictEqual(launchedHrefs, [SPOTIFY_ANDROID_WAKE_INTENT_URI]);
            assert.strictEqual(shouldRetainPendingMobileWake(hiddenWake.started, 'hidden'), true);
            assert.strictEqual(shouldRetainPendingMobileWake(hiddenWake.started, 'hidden', false), false);
            assert.strictEqual(shouldRetainPendingMobileWake(hiddenWake.started, 'visible'), false);
            assert.strictEqual(shouldRetainPendingMobileWake(true, 'hidden'), false);

            // 5. Stops polling immediately when `dj.isMobileWakeRequired()` becomes `false` (device already awake
            //    and playing) or when a non-retryable 403/429 error occurs, instead of hammering `resume` 5 times
            let awakeResumeAttempts = 0;
            let terminalStopCount = 0;
            const alreadyAwakeWake = await runMobileSpotifyWakeSequence({
                dj: {
                    getDevices: async () => [
                        { id: 'pixel_10_pro_xl', name: 'Pixel 10 Pro XL', type: 'Smartphone', is_active: true, is_restricted: false } as SpotifyApi.UserDevice,
                    ],
                    isMobileWakeRequired: () => false,
                    resume: async () => {
                        awakeResumeAttempts++;
                        return { ok: false };
                    },
                },
                launchUri: () => true,
                pollDelaysMs: [0, 0, 0, 0, 0],
                delayFn: async () => {},
                onTerminalStop: () => {
                    terminalStopCount++;
                },
            });
            assert.deepStrictEqual(alreadyAwakeWake, { launched: true, started: false });
            assert.strictEqual(awakeResumeAttempts, 1);
            assert.strictEqual(terminalStopCount, 1);
        } finally {
            if (origNav) {
                Object.defineProperty(globalThis, 'navigator', origNav);
            } else {
                delete (globalThis as Record<string, unknown>).navigator;
            }
            if (origDoc) {
                Object.defineProperty(globalThis, 'document', origDoc);
            } else {
                delete (globalThis as Record<string, unknown>).document;
            }
        }
    });

    it('resolveDisplayedDeviceName clears ghost device name when Spotify freezes (devices: []) while preserving optimistic fallback, and applyStoredConfigToDJ syncs personalPreference', () => {
        const pixelDevice: SpotifyApi.UserDevice = {
            id: 'pixel_10_pro_xl',
            name: 'Pixel 10 Pro XL',
            type: 'Smartphone',
            is_active: false,
            is_private_session: false,
            is_restricted: false,
            volume_percent: 80,
        };

        // 1. Frozen Android 17 Spotify: playbackState is null and devices is [] (hasFetchedDevices: true) -> clears ghost "Pixel 10 Pro XL" to ""
        assert.strictEqual(
            resolveDisplayedDeviceName({
                playbackState: null,
                devices: [],
                preferredDeviceId: 'pixel_10_pro_xl',
                isMobile: true,
                previousDeviceName: 'Pixel 10 Pro XL',
                hasFetchedDevices: true,
            }),
            ''
        );
        // Before initial device fetch completes (`hasFetchedDevices: false`), preserves previousDeviceName cleanly
        assert.strictEqual(
            resolveDisplayedDeviceName({
                playbackState: null,
                devices: [],
                preferredDeviceId: 'pixel_10_pro_xl',
                isMobile: true,
                previousDeviceName: 'Pixel 10 Pro XL',
                hasFetchedDevices: false,
            }),
            'Pixel 10 Pro XL'
        );

        // 2. Optimistic startup fallback (__optimisticFallback: true) -> preserves previousDeviceName without flicker
        assert.strictEqual(
            resolveDisplayedDeviceName({
                playbackState: {
                    is_playing: true,
                    __optimisticFallback: true,
                } as SpotifyApi.CurrentPlaybackResponse,
                devices: [],
                preferredDeviceId: null,
                isMobile: true,
                previousDeviceName: 'Pixel 10 Pro XL',
                hasFetchedDevices: true,
            }),
            'Pixel 10 Pro XL'
        );

        // 3. Standby device present in Connect while playbackState is null -> displays target device name
        assert.strictEqual(
            resolveDisplayedDeviceName({
                playbackState: null,
                devices: [pixelDevice],
                preferredDeviceId: null,
                isMobile: true,
                previousDeviceName: '',
                hasFetchedDevices: true,
            }),
            'Pixel 10 Pro XL'
        );

        // 4. STORAGE_KEYS.PERSONAL_PREFERENCE reloads config and propagates into DJCore
        assert.strictEqual(classifyStorageEventAction(STORAGE_KEYS.PERSONAL_PREFERENCE), 'reload_config');
        store[STORAGE_KEYS.PERSONAL_PREFERENCE] = 'ライブ音源を優先し、EDMリミックスは除外する';
        const dj = new DJCore('fake_token');
        applyStoredConfigToDJ(dj);
        assert.strictEqual(
            dj.getDJStatus().config.personalPreference,
            'ライブ音源を優先し、EDMリミックスは除外する'
        );
    });

    it('wires AI filter total-failure warnings through DJCore error callbacks without halting playback and classifies missing token in setActiveDevice', async () => {
        const dj = new DJCore('fake_token');
        const warnings: string[] = [];
        dj.setErrorCallback((msg) => {
            warnings.push(msg);
        });

        const internal = dj as unknown as {
            spotify: {
                searchTracks: (q: string) => Promise<{ tracks: { items: Track[] } }>;
            };
            ai: {
                filterTracksWithAI: () => Promise<{ id: string; score: number; vibeTag: string; selectionReason: string }[]>;
                getLastFilterError: () => string | null;
                hadChunkFilterError: () => boolean;
            };
        };

        const sampleTrack = makeTrack({
            id: 'ai_warn_1',
            uri: 'spotify:track:ai_warn_1',
            name: 'Fallback Song',
            artistName: 'Fallback Artist',
        });
        (sampleTrack as Track & { popularity: number }).popularity = 80;

        internal.spotify.searchTracks = async () => ({
            tracks: { items: [sampleTrack] },
        });
        internal.ai = {
            filterTracksWithAI: async () => [
                {
                    id: sampleTrack.uri,
                    score: 70,
                    vibeTag: '#Fallback',
                    selectionReason: 'Fallback reason',
                },
            ],
            getLastFilterError: () => 'Gemini API Error: 429 Quota exceeded',
            hadChunkFilterError: () => true,
        };

        const tracks = await dj.searchTracks(['chill'], undefined, {
            userRequest: 'chill',
            thought: 'chill',
        });

        assert.strictEqual(tracks.length, 1);
        assert.strictEqual(tracks[0].uri, sampleTrack.uri);
        assert.strictEqual(warnings.length, 1);
        assert.match(warnings[0], /AI選曲フィルタリングに失敗したため、Spotify検索結果をそのまま使用しました/);
        assert.match(warnings[0], /429 Quota exceeded/);

        // SpotifyPlayerClient.setActiveDevice classifies missing token as auth_expired (401)
        const notifiedErrors: SpotifyApiErrorInfo[] = [];
        const noTokenClient = new SpotifyPlayerClient(
            {
                getAccessToken: () => '',
            } as unknown as import('spotify-web-api-js').default.SpotifyWebApiJs,
            (err) => notifiedErrors.push(err)
        );
        const setDevRes = await noTokenClient.setActiveDevice('dev_1');
        assert.strictEqual(setDevRes.ok, false);
        assert.strictEqual(setDevRes.status, 401);
        assert.strictEqual(setDevRes.error?.category, 'auth_expired');
        assert.strictEqual(notifiedErrors.length, 1);
        assert.strictEqual(notifiedErrors[0].category, 'auth_expired');

        // runMobileSpotifyWakeSequence forwards terminal SpotifyApiErrorInfo to onTerminalStop
        let capturedTerminalErr: SpotifyApiErrorInfo | undefined;
        await runMobileSpotifyWakeSequence({
            dj: {
                getDevices: async () => [
                    { id: 'phone_1', name: 'Phone', type: 'Smartphone', is_active: false, is_restricted: false } as SpotifyApi.UserDevice,
                ],
                resume: async () => ({
                    ok: false,
                    status: 403,
                    error: {
                        status: 403,
                        category: 'forbidden',
                        operation: 'play',
                        message: 'Spotify Premium required (403)',
                    },
                }),
            },
            launchUri: () => true,
            pollDelaysMs: [0],
            delayFn: async () => {},
            onTerminalStop: (err) => {
                capturedTerminalErr = err;
            },
        });
        assert.strictEqual(capturedTerminalErr?.category, 'forbidden');
        assert.strictEqual(capturedTerminalErr?.status, 403);
    });

    it('exposes DJCore.getAIConfigSummary, clears lastError via clearLastError/initAI/clearAI, and forwards AbortSignal in analyzeImage', async () => {
        const dj = new DJCore('fake_token');
        assert.strictEqual(dj.getAIConfigSummary(), null);

        const observedLastErrors: Array<string | null> = [];
        const unsub = dj.subscribe((snap) => {
            observedLastErrors.push(snap.lastError);
        });

        dj.initAI('gemini', 'AIza_test', 'gemini-2.5-pro');
        assert.deepStrictEqual(dj.getAIConfigSummary(), {
            provider: 'gemini',
            model: 'gemini-4-hydrogen',
        });

        // Inject a warning to populate lastError, then clear via clearLastError()
        const internal = dj as unknown as {
            handleAIWarning: (msg: string) => void;
            ai: {
                getModelName: () => string;
                analyzeImage: (
                    base64Image: string,
                    mimeType: string,
                    options?: { signal?: AbortSignal }
                ) => Promise<string>;
            };
        };
        internal.handleAIWarning('Temporary AI filter warning');
        assert.strictEqual(dj.getStateSnapshot().lastError, 'Temporary AI filter warning');

        dj.clearLastError();
        assert.strictEqual(dj.getStateSnapshot().lastError, null);
        assert.strictEqual(observedLastErrors[observedLastErrors.length - 1], null);

        // initAI also clears any stale lastError
        internal.handleAIWarning('Another stale warning');
        assert.strictEqual(dj.getStateSnapshot().lastError, 'Another stale warning');
        dj.initAI('openai', 'sk_test', 'gpt-5.4-mini');
        assert.deepStrictEqual(dj.getAIConfigSummary(), {
            provider: 'openai',
            model: 'gpt-5.4-mini',
        });
        assert.strictEqual(dj.getStateSnapshot().lastError, null);

        // analyzeImage forwards { signal } to AIService.analyzeImage
        let receivedSignal: AbortSignal | undefined;
        internal.ai = {
            getModelName: () => 'gpt-5.4-mini',
            analyzeImage: async (_base64, _mime, options) => {
                receivedSignal = options?.signal;
                return 'Night city jazz groove';
            },
        };
        const abortCtrl = new AbortController();
        const result = await dj.analyzeImage('YmFzZTY0', 'image/jpeg', { signal: abortCtrl.signal });
        assert.strictEqual(result, 'Night city jazz groove');
        assert.strictEqual(receivedSignal, abortCtrl.signal);

        // clearAI resets summary to null and clears lastError
        internal.handleAIWarning('Before clearAI');
        dj.clearAI();
        assert.strictEqual(dj.getAIConfigSummary(), null);
        assert.strictEqual(dj.getStateSnapshot().lastError, null);

        unsub();
    });

    it('runPlayerConfigReload applies stored AI config and clears lastError synchronously before awaiting pending Spotify token refresh', async () => {
        const dj = new DJCore('expired_token');
        dj.initAI('openai', 'sk_old', 'gpt-5.4-mini');
        const internal = dj as unknown as { handleAIWarning: (msg: string) => void };
        internal.handleAIWarning('Stale OpenAI error');
        assert.strictEqual(dj.getStateSnapshot().lastError, 'Stale OpenAI error');

        // Update storage to Gemini 4 Hydrogen while access token is expired and refresh token exists
        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_123';
        store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = '';
        store[STORAGE_KEYS.SPOTIFY_EXPIRES_AT] = String(Date.now() - 10_000);
        store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN] = 'refresh_tok_1';
        store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'gemini';
        store[STORAGE_KEYS.GEMINI_API_KEY] = 'AIza_new';
        store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-4-hydrogen';
        store[STORAGE_KEYS.AI_FILTERING_ENABLED] = 'false';

        let resolveRefresh!: (token: string | null) => void;
        const origRefresh = SpotifyAuth.refreshToken;
        SpotifyAuth.refreshToken = () =>
            new Promise<string | null>((resolve) => {
                resolveRefresh = resolve;
            });

        const errorsSeen: Array<string | null> = [];
        let currentStatus = '⚠️ Previous AI warning';
        let attachCalledWith: string | null = null;
        let onboardingDuringRefresh: boolean | null = null;
        const internalStatus = dj as unknown as { statusText: string };
        internalStatus.statusText = '⚠️ Previous AI warning';

        try {
            const reloadPromise = runPlayerConfigReload({
                getDJ: () => dj,
                stopBackgroundKeepAlive: () => {},
                setSetupStatus: () => {},
                setNeedsOnboarding: (needs) => {
                    onboardingDuringRefresh = needs;
                },
                setAuthorized: () => {},
                setError: (err) => {
                    errorsSeen.push(err);
                },
                setStatus: (updater) => {
                    currentStatus = typeof updater === 'function' ? updater(currentStatus) : updater;
                },
                clearPendingAIWarning: () => {},
                attachDJInstance: (token) => {
                    attachCalledWith = token;
                },
                resetLoggedOutState: () => {},
            });

            // Synchronously BEFORE refresh resolves:
            assert.deepStrictEqual(dj.getAIConfigSummary(), {
                provider: 'gemini',
                model: 'gemini-4-hydrogen',
            });
            assert.strictEqual(dj.getDJStatus().config.aiFiltering, false);
            assert.strictEqual(dj.getStateSnapshot().lastError, null);
            assert.strictEqual(dj.getStateSnapshot().status, 'Ready');
            assert.strictEqual(currentStatus, 'Ready');
            assert.deepStrictEqual(errorsSeen, [null]);
            assert.strictEqual(onboardingDuringRefresh, false);
            assert.strictEqual(attachCalledWith, null);

            resolveRefresh('fresh_access_token');
            await reloadPromise;
            assert.strictEqual(attachCalledWith, 'fresh_access_token');
        } finally {
            SpotifyAuth.refreshToken = origRefresh;
        }
    });

    it('runPlayerConfigReload handles SpotifyAuth.refreshToken rejection cleanly without unhandled promise rejections', async () => {
        const dj = new DJCore('expired_token');
        store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_123';
        store[STORAGE_KEYS.SPOTIFY_ACCESS_TOKEN] = '';
        store[STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN] = 'refresh_tok_1';
        store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'gemini';
        store[STORAGE_KEYS.GEMINI_API_KEY] = 'AIza_new';

        const origRefresh = SpotifyAuth.refreshToken;
        SpotifyAuth.refreshToken = async () => {
            throw new Error('Network down during refresh');
        };

        const errorsSeen: Array<string | null> = [];
        let loggedOutStatus: string | null = null;
        let currentStatus = 'Ready';

        try {
            await runPlayerConfigReload({
                getDJ: () => dj,
                stopBackgroundKeepAlive: () => {},
                setSetupStatus: () => {},
                setNeedsOnboarding: () => {},
                setAuthorized: () => {},
                setError: (err) => {
                    errorsSeen.push(err);
                },
                setStatus: (updater) => {
                    currentStatus = typeof updater === 'function' ? updater(currentStatus) : updater;
                },
                clearPendingAIWarning: () => {},
                attachDJInstance: () => {},
                resetLoggedOutState: (_setup, nextStatus) => {
                    loggedOutStatus = nextStatus;
                },
            });

            assert.strictEqual(loggedOutStatus, 'connect_needed');
            assert.strictEqual(errorsSeen[0], null);
            assert.strictEqual(errorsSeen[errorsSeen.length - 1], 'Network down during refresh');
        } finally {
            SpotifyAuth.refreshToken = origRefresh;
        }
    });

    it('guards rapid double-tap on voice input Mic before onstart fires without spawning duplicate SpeechRecognition sessions', () => {
        const createdInstances: Array<{
            instance: ISpeechRecognition;
            startCalls: number;
            abortCalls: number;
            stopCalls: number;
        }> = [];

        class MockSpeechRecognition implements ISpeechRecognition {
            continuous = false;
            interimResults = false;
            lang = 'ja-JP';
            onstart: ((this: ISpeechRecognition, ev: Event) => void) | null = null;
            onresult: ((this: ISpeechRecognition, ev: SpeechRecognitionEvent) => void) | null = null;
            onerror: ((this: ISpeechRecognition, ev: Event) => void) | null = null;
            onend: ((this: ISpeechRecognition, ev: Event) => void) | null = null;

            private record = {
                instance: this as ISpeechRecognition,
                startCalls: 0,
                abortCalls: 0,
                stopCalls: 0,
            };

            constructor() {
                createdInstances.push(this.record);
            }

            addEventListener(): void {}
            removeEventListener(): void {}
            dispatchEvent(): boolean {
                return true;
            }
            start(): void {
                this.record.startCalls++;
            }
            stop(): void {
                this.record.stopCalls++;
            }
            abort(): void {
                this.record.abortCalls++;
            }
        }

        const listeningStates: boolean[] = [];
        const transcripts: string[] = [];
        const errors: string[] = [];

        const controller = createVoiceInputController({
            onListeningChange: (val) => listeningStates.push(val),
            onResult: (text) => transcripts.push(text),
            onError: (msg) => errors.push(msg),
            getSpeechRecognitionCtor: () => MockSpeechRecognition,
        });

        // 1st tap starts recognition; onstart has NOT fired yet
        controller.toggleListening();
        assert.strictEqual(createdInstances.length, 1);
        assert.strictEqual(createdInstances[0].startCalls, 1);
        assert.strictEqual(controller.hasActiveInstance(), true);

        // Rapid 2nd tap BEFORE onstart fires -> aborts cleanly and does NOT construct a 2nd session
        const firstInstance = createdInstances[0].instance;
        const staleOnStart = firstInstance.onstart;
        controller.toggleListening();
        assert.strictEqual(createdInstances.length, 1);
        assert.strictEqual(createdInstances[0].abortCalls, 1);
        assert.strictEqual(controller.hasActiveInstance(), false);
        assert.strictEqual(listeningStates[listeningStates.length - 1], false);
        assert.strictEqual(firstInstance.onstart, null);

        // Even if an old callback reference were somehow invoked, it cannot re-flip state
        staleOnStart?.call(firstInstance, new Event('start'));
        assert.strictEqual(listeningStates[listeningStates.length - 1], false);
        assert.deepStrictEqual(transcripts, []);
        assert.deepStrictEqual(errors, []);
    });
});
