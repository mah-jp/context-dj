import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    isDJBusyStatus,
    formatShareText,
    formatScheduleRecallText,
    resolveAIConfigFromStorage,
    computeSetupStatus,
    shouldShowOnboarding,
} from '../src/lib/player-helpers';
import {
    DEFAULT_MODELS,
    STORAGE_KEYS,
} from '../src/lib/constants';
import { validateVisionAnalysisOutput } from '../src/hooks/useVisionInput';
import { formatVoiceStartError } from '../src/hooks/useVoiceInput';
import {
    getMinuteBucketEpochMs,
    getDelayUntilNextMinuteMs,
} from '../src/hooks/useMinuteClock';
import { ScheduleItem, Track } from '../src/lib/types';

function makeTrack(overrides: {
    name?: string;
    artists?: { name: string }[];
} = {}): Track {
    return {
        id: 'trk_1',
        uri: 'spotify:track:trk_1',
        name: overrides.name ?? 'Midnight City',
        artists: overrides.artists ?? [{ name: 'M83' }],
        album: { name: 'Hurry Up', images: [] },
        type: 'track',
    } as unknown as Track;
}

describe('player-helpers & hook pure utilities', () => {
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
        g.window = { localStorage: localStorageMock };
        g.localStorage = localStorageMock;
    });

    describe('isDJBusyStatus', () => {
        it('returns true only for active AI/curation/search/preload phases or explicit flags', () => {
            assert.strictEqual(isDJBusyStatus('🤖 AI is thinking... (AIが考え中...)'), true);
            assert.strictEqual(isDJBusyStatus('📸 Analyzing image... (画像を解析中...)'), true);
            assert.strictEqual(isDJBusyStatus('🤖 AI Filtering... (AIが選曲を精査中...)'), true);
            assert.strictEqual(isDJBusyStatus('🔎 Curating & preparing tracks... (楽曲を選曲・準備中...)'), true);
            assert.strictEqual(isDJBusyStatus('🔎 Searching: jazz... (選曲中...)'), true);
            assert.strictEqual(isDJBusyStatus('🔎 Finishing preload: jazz... (選曲仕上げ中...)'), true);
            assert.strictEqual(isDJBusyStatus('  🤖 AI is thinking...  '), true);

            assert.strictEqual(isDJBusyStatus('Ready', { isSubmitting: true }), true);
            assert.strictEqual(isDJBusyStatus('Ready', { isAnalyzingImage: true }), true);
        });

        it('never locks busy state on Starting playback, Ready, standby, wake, or error statuses', () => {
            assert.strictEqual(isDJBusyStatus('▶️ Starting playback... (再生開始中...)'), false);
            assert.strictEqual(isDJBusyStatus('▶️ Starting playback... (再生を開始しています...)'), false);
            assert.strictEqual(isDJBusyStatus('▶️ Starting next curated set... (次の選曲セットを再生開始中...)'), false);
            assert.strictEqual(isDJBusyStatus('Ready'), false);
            assert.strictEqual(isDJBusyStatus(''), false);
            assert.strictEqual(isDJBusyStatus('⏰ Waiting for 23:00... (23:00の開始を待機中...)'), false);
            assert.strictEqual(isDJBusyStatus('⚠️ Image Analysis Failed'), false);
            assert.strictEqual(isDJBusyStatus('📱 Tap "Wake Spotify & Play" to resume backgrounded Spotify'), false);
            assert.strictEqual(isDJBusyStatus('⏳ Selected track loaded on Spotify, buffering audio...'), false);
        });
    });

    describe('formatShareText', () => {
        it('formats track, artists, normalized context, and #ContextDJ hashtag', () => {
            const track = makeTrack({
                name: 'Plastic Love',
                artists: [{ name: 'Mariya Takeuchi' }, { name: 'Tatsuro Yamashita' }],
            });
            const formatted = formatShareText(track, '  Late   night \n city   pop  ');
            assert.strictEqual(
                formatted,
                '🎵 Plastic Love / Mariya Takeuchi, Tatsuro Yamashita\n🧠 Context: "Late night city pop"\n#ContextDJ'
            );
        });

        it('truncates context over 80 characters with ellipsis and falls back to Freestyle and Unknown Artist', () => {
            const longQuery = 'A'.repeat(95);
            const trackNoArtists = makeTrack({ name: 'Mystery Song', artists: [] });
            const truncated = formatShareText(trackNoArtists, longQuery);
            assert.strictEqual(
                truncated,
                `🎵 Mystery Song / Unknown Artist\n🧠 Context: "${'A'.repeat(80)}..."\n#ContextDJ`
            );

            assert.strictEqual(
                formatShareText(trackNoArtists, null),
                '🎵 Mystery Song / Unknown Artist\n🧠 Context: Freestyle\n#ContextDJ'
            );
            assert.strictEqual(
                formatShareText(trackNoArtists, '   '),
                '🎵 Mystery Song / Unknown Artist\n🧠 Context: Freestyle\n#ContextDJ'
            );
        });
    });

    describe('formatScheduleRecallText', () => {
        it('prioritizes queries > query > userRequest > empty string', () => {
            const fullItem: ScheduleItem = {
                start: '20:00',
                end: '22:00',
                query: 'single query',
                queries: ['piano jazz', '  ', 'night cafe'],
                userRequest: 'original request',
            };
            assert.strictEqual(formatScheduleRecallText(fullItem), 'piano jazz, night cafe');

            assert.strictEqual(
                formatScheduleRecallText({
                    start: '20:00',
                    end: '22:00',
                    queries: ['  ', ''],
                    query: '  single query  ',
                    userRequest: 'original request',
                }),
                'single query'
            );

            assert.strictEqual(
                formatScheduleRecallText({
                    start: '20:00',
                    end: '22:00',
                    query: '   ',
                    userRequest: '  play lo-fi beats  ',
                }),
                'play lo-fi beats'
            );

            assert.strictEqual(
                formatScheduleRecallText({
                    start: '20:00',
                    end: '22:00',
                    query: '',
                }),
                ''
            );
        });
    });

    describe('resolveAIConfigFromStorage (with Gemini model migration)', () => {
        it('migrates legacy Gemini models to Gemini 4 / 3.5 equivalents while preserving OpenAI and custom models', () => {
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_1';
            store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'gemini';
            store[STORAGE_KEYS.GEMINI_API_KEY] = 'AIza_key';
            store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-flash-latest';

            assert.deepStrictEqual(resolveAIConfigFromStorage(), {
                provider: 'gemini',
                apiKey: 'AIza_key',
                model: DEFAULT_MODELS.GEMINI,
            });
            assert.deepStrictEqual(computeSetupStatus(), { hasClientId: true, hasAiKey: true });

            store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-2.0-flash-lite';
            assert.strictEqual(resolveAIConfigFromStorage()?.model, 'gemini-3.5-flash-lite');

            store[STORAGE_KEYS.GEMINI_MODEL] = 'gemini-4-neon';
            assert.strictEqual(resolveAIConfigFromStorage()?.model, 'gemini-4-neon');

            store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'openai';
            store[STORAGE_KEYS.OPENAI_API_KEY] = 'sk_test';
            store[STORAGE_KEYS.OPENAI_MODEL] = '';
            assert.deepStrictEqual(resolveAIConfigFromStorage(), {
                provider: 'openai',
                apiKey: 'sk_test',
                model: DEFAULT_MODELS.OPENAI,
            });
        });

        it('computes onboarding state cleanly when provider key is missing', () => {
            store[STORAGE_KEYS.SPOTIFY_CLIENT_ID] = 'cid_1';
            store[STORAGE_KEYS.SELECTED_AI_PROVIDER] = 'gemini';
            store[STORAGE_KEYS.OPENAI_API_KEY] = 'sk_unused';
            // Gemini key is missing
            const status = computeSetupStatus();
            assert.deepStrictEqual(status, { hasClientId: true, hasAiKey: false });
            assert.strictEqual(
                shouldShowOnboarding({ setupStatus: status, authorized: true, isAuthPending: true }),
                true
            );
        });
    });

    describe('useVisionInput & useVoiceInput helpers', () => {
        it('rejects empty and legacy placeholder Vision responses', () => {
            assert.throws(() => validateVisionAnalysisOutput(''), /画像から情景を解析できませんでした/);
            assert.throws(() => validateVisionAnalysisOutput('   \n '), /画像から情景を解析できませんでした/);
            assert.throws(() => validateVisionAnalysisOutput('No description.'), /画像から情景を解析できませんでした/);
            assert.throws(() => validateVisionAnalysisOutput('no description'), /画像から情景を解析できませんでした/);
            assert.throws(
                () => validateVisionAnalysisOutput('AI backend not configured for Vision.'),
                /画像から情景を解析できませんでした/
            );

            assert.strictEqual(
                validateVisionAnalysisOutput('  夕暮れの海辺に合うチルなローファイビーツ  '),
                '夕暮れの海辺に合うチルなローファイビーツ'
            );
        });

        it('includes concrete error detail in formatVoiceStartError', () => {
            const errMsg = formatVoiceStartError(new Error('InvalidStateError: already started'));
            assert.match(errMsg, /InvalidStateError: already started/);
            assert.match(errMsg, /音声入力の開始に失敗しました/);

            const strMsg = formatVoiceStartError('Permission denied');
            assert.match(strMsg, /Permission denied/);

            const emptyMsg = formatVoiceStartError('');
            assert.strictEqual(
                emptyMsg,
                'Failed to start voice input. Please try again. (音声入力の開始に失敗しました)'
            );
        });
    });

    describe('useMinuteClock boundary helpers', () => {
        it('floors timestamps to minute buckets and computes accurate rollover delays', () => {
            const exactMinute = Date.UTC(2026, 11, 1, 12, 0, 0, 0);
            assert.strictEqual(getMinuteBucketEpochMs(exactMinute), exactMinute);
            assert.strictEqual(getDelayUntilNextMinuteMs(exactMinute), 60_050);

            const justBeforeRollover = Date.UTC(2026, 11, 1, 12, 0, 59, 999);
            assert.strictEqual(getMinuteBucketEpochMs(justBeforeRollover), exactMinute);
            assert.strictEqual(getDelayUntilNextMinuteMs(justBeforeRollover), 51);

            const midMinute = Date.UTC(2026, 11, 1, 12, 0, 30, 0);
            assert.strictEqual(getMinuteBucketEpochMs(midMinute), exactMinute);
            assert.strictEqual(getDelayUntilNextMinuteMs(midMinute), 30_050);

            const nextMinute = Date.UTC(2026, 11, 1, 12, 1, 0, 0);
            assert.strictEqual(getMinuteBucketEpochMs(nextMinute), nextMinute);
        });
    });
});
