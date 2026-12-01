import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DJRunner, formatDuration, renderProgressBar } from '../src/cli/dj-runner';
import { CLIConfig, loadConfig } from '../src/cli/config';
import { Track } from '../src/lib/dj-core';

describe('CLI DJRunner', () => {
    const baseConfig: CLIConfig = {
        spotifyClientId: 'cid',
        spotifyRefreshToken: 'refresh_token',
        spotifyAccessToken: 'valid_token',
        spotifyExpiresAt: Date.now() + 3600_000,
        aiProvider: 'gemini',
        aiApiKey: 'ai_key',
    };

    beforeEach(() => {
        if (typeof globalThis.localStorage !== 'undefined') {
            globalThis.localStorage.clear();
        }
    });

    it('synchronizes DJCore state/logs and prepends external logs in newest-first order', async () => {
        const runner = new (DJRunner as unknown as { new(cfg: CLIConfig, token: string): DJRunner })(
            { ...baseConfig },
            'valid_token'
        );

        runner.addExternalLog('First external event');
        runner.addExternalLog('Second external event');

        const state = runner.getState();
        assert.strictEqual(state.logs.length, 2);
        assert.ok(state.logs[0].includes('Second external event'));
        assert.ok(state.logs[1].includes('First external event'));
    });

    it('selectDevice updates activeDevice to the selected device even when Spotify API still reports an old device as active', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-dj-runner-test-'));
        const tmpConfigPath = path.join(tmpDir, 'config.json');
        const prevEnv = process.env.CONTEXT_DJ_CONFIG;
        process.env.CONTEXT_DJ_CONFIG = tmpConfigPath;

        try {
            const runner = new (DJRunner as unknown as { new(cfg: CLIConfig, token: string): DJRunner })(
                { ...baseConfig },
                'valid_token'
            );
            const internal = runner as unknown as {
                djCore: {
                    setActiveDevice: (id: string) => Promise<void>;
                    getDevices: () => Promise<SpotifyApi.UserDevice[]>;
                };
                config: CLIConfig;
            };

            let transferredTo = '';
            internal.djCore.setActiveDevice = async (id: string) => {
                transferredTo = id;
            };
            internal.djCore.getDevices = async () => [
                { id: 'dev_old', name: 'Old Speaker', is_active: true } as SpotifyApi.UserDevice,
                { id: 'dev_new', name: 'Headphones', is_active: false } as SpotifyApi.UserDevice,
            ];

            await runner.selectDevice('dev_new');

            assert.strictEqual(transferredTo, 'dev_new');
            assert.strictEqual(internal.config.defaultDeviceId, 'dev_new');
            assert.strictEqual(runner.getState().activeDevice?.id, 'dev_new');
            assert.strictEqual(loadConfig()?.defaultDeviceId, 'dev_new');
        } finally {
            if (prevEnv === undefined) {
                delete process.env.CONTEXT_DJ_CONFIG;
            } else {
                process.env.CONTEXT_DJ_CONFIG = prevEnv;
            }
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('pollPlayback respects convergence guard after transport controls', async () => {
        const runner = new (DJRunner as unknown as { new(cfg: CLIConfig, token: string): DJRunner })(baseConfig, 'valid_token');
        const trackA = {
            id: 'tA',
            uri: 'spotify:track:tA',
            name: 'Track A',
            type: 'track',
            artists: [{ name: 'Artist A' }],
        } as unknown as Track;
        const trackB = {
            id: 'tB',
            uri: 'spotify:track:tB',
            name: 'Track B',
            type: 'track',
            artists: [{ name: 'Artist B' }],
        } as unknown as Track;

        let apiTrack: Track = trackA;
        let pollCalls = 0;

        const internal = runner as unknown as {
            djCore: {
                getPlaybackState: () => Promise<SpotifyApi.CurrentPlaybackResponse | null>;
                next: () => Promise<{ ok: boolean }>;
            };
        };

        internal.djCore.getPlaybackState = async () => {
            pollCalls++;
            // Simulate Spotify transitioning to trackB on the second poll
            if (pollCalls >= 3) {
                apiTrack = trackB;
            }
            return {
                is_playing: true,
                item: apiTrack,
                progress_ms: 1000,
            } as unknown as SpotifyApi.CurrentPlaybackResponse;
        };
        internal.djCore.next = async () => ({ ok: true });

        // Initial poll sets currentTrack to Track A
        await runner.pollPlayback();
        assert.strictEqual(runner.getState().currentTrack?.uri, 'spotify:track:tA');

        // Calling next() polls until Track B arrives
        await runner.next();
        assert.strictEqual(runner.getState().currentTrack?.uri, 'spotify:track:tB');

        // Transient null playback response preserves currentTrack instead of wiping it
        internal.djCore.getPlaybackState = async () => null;
        await runner.pollPlayback();
        assert.strictEqual(runner.getState().currentTrack?.uri, 'spotify:track:tB');
    });

    it('surfaces Spotify API errors in status and preserves onTracksPlayed convergence target during resume()', async () => {
        const runner = new (DJRunner as unknown as { new(cfg: CLIConfig, token: string): DJRunner })(
            { ...baseConfig },
            'valid_token'
        );

        const internal = runner as unknown as {
            djCore: DJCore;
            convergence: { syncUntilConverged: (opts: Record<string, unknown>) => Promise<void> };
        };
        type DJCore = {
            resume: () => Promise<{ ok: boolean }>;
            getLastPlayTime: () => number;
        };

        // 1. Triggering a Spotify API error inside djCore updates runner status with concrete message
        const coreInternal = (runner as unknown as { djCore: { handleSpotifyApiError: (e: unknown) => void } }).djCore;
        coreInternal.handleSpotifyApiError({
            status: 403,
            category: 'premium_required',
            operation: 'play',
            message: 'Spotify Premium is required for playback control.',
        });
        assert.strictEqual(runner.getState().status, '⚠️ Spotify Premium is required for playback control.');

        // 2. When resume() starts session tracks (updating lastPlayTime and firing onTracksPlayed),
        // DJRunner.resume() must NOT overwrite onTracksPlayed's expectedTrackUri convergence target
        const syncTargets: Record<string, unknown>[] = [];
        internal.convergence.syncUntilConverged = async (opts) => {
            syncTargets.push(opts);
        };

        let mockPlayTime = 1000;
        internal.djCore.getLastPlayTime = () => mockPlayTime;
        const onTracksPlayedCb = (runner as unknown as { djCore: { onTracksPlayed?: (tracks: Track[]) => void } }).djCore.onTracksPlayed;
        internal.djCore.resume = async () => {
            mockPlayTime = 2000;
            onTracksPlayedCb?.([
                {
                    id: 'session_1',
                    uri: 'spotify:track:session_1',
                    name: 'Session Track 1',
                    type: 'track',
                    artists: [{ name: 'Artist' }],
                } as unknown as Track,
            ]);
            return { ok: true };
        };

        await runner.resume();
        assert.strictEqual(syncTargets.length, 1);
        assert.strictEqual(syncTargets[0].expectedTrackUri, 'spotify:track:session_1');
    });

    it('preserves waiting status in sendRequest when user schedules a future start time', async () => {
        const runner = new (DJRunner as unknown as { new(cfg: CLIConfig, token: string): DJRunner })(
            { ...baseConfig },
            'valid_token'
        );
        const internal = runner as unknown as {
            ensureFreshToken: () => Promise<void>;
            pollPlayback: () => Promise<null>;
            djCore: {
                createSchedule: () => Promise<{ start: string; end: string; query: string }[]>;
                getDJStatus: () => { currentThought: string };
                getProcessLog: () => string[];
                processDJLoop: () => Promise<void>;
                getStateSnapshot: () => { status: string };
            };
        };
        internal.ensureFreshToken = async () => {};
        internal.pollPlayback = async () => null;
        internal.djCore.createSchedule = async () => [{ start: '23:00', end: '01:00', query: 'piano jazz' }];
        internal.djCore.getDJStatus = () => ({ currentThought: 'Midnight piano' });
        internal.djCore.getProcessLog = () => ['Scheduled for 23:00'];
        internal.djCore.processDJLoop = async () => {};
        internal.djCore.getStateSnapshot = () => ({ status: '⏰ Waiting for 23:00... (23:00の開始を待機中...)' });

        await runner.sendRequest('23時からはピアノのJazzを聴きたい');
        assert.strictEqual(runner.getState().status, '⏰ Waiting for 23:00... (23:00の開始を待機中...)');

        // Also preserves ⚠️ warning statuses (e.g. superseded generation or device warning) instead of overwriting with Playing
        internal.djCore.getStateSnapshot = () => ({ status: '⚠️ Please open Spotify (Spotifyを開いてください)' });
        await runner.sendRequest('ジャズを流して');
        assert.strictEqual(runner.getState().status, '⚠️ Please open Spotify (Spotifyを開いてください)');

        // Also preserves AI filter fallback warning surfaced via lastError
        internal.djCore.getStateSnapshot = () => ({
            status: 'Ready',
            lastError: 'AI選曲フィルタリングに失敗したため、Spotify検索結果をそのまま使用しました: 429',
        } as unknown as { status: string });
        await runner.sendRequest('ロックを流して');
        assert.strictEqual(
            runner.getState().status,
            '⚠️ AI選曲フィルタリングに失敗したため、Spotify検索結果をそのまま使用しました: 429'
        );
    });

    it('rejects concurrent sendRequest while processing, releases lock on error, and throws in DJRunner.create when unconfigured', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-dj-missing-cfg-'));
        const prevEnv = process.env.CONTEXT_DJ_CONFIG;
        process.env.CONTEXT_DJ_CONFIG = path.join(tmpDir, 'nonexistent.json');
        try {
            await assert.rejects(
                async () => DJRunner.create(),
                /No configuration found/
            );
        } finally {
            if (prevEnv === undefined) {
                delete process.env.CONTEXT_DJ_CONFIG;
            } else {
                process.env.CONTEXT_DJ_CONFIG = prevEnv;
            }
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }

        const runner = new (DJRunner as unknown as { new(cfg: CLIConfig, token: string): DJRunner })(
            { ...baseConfig },
            'valid_token'
        );
        let releaseRequest!: () => void;
        const blocked = new Promise<void>((resolve) => {
            releaseRequest = resolve;
        });
        const internal = runner as unknown as {
            ensureFreshToken: () => Promise<void>;
            djCore: {
                createSchedule: () => Promise<never>;
            };
        };
        internal.ensureFreshToken = async () => {
            await blocked;
        };
        internal.djCore.createSchedule = async () => {
            throw new Error('AI backend offline');
        };

        const firstPromise = runner.sendRequest('jazz');
        await assert.rejects(
            async () => runner.sendRequest('rock'),
            /Already processing a music request/
        );
        releaseRequest();
        await assert.rejects(async () => firstPromise, /AI backend offline/);
        assert.match(runner.getState().status, /^Error: AI backend offline/);

        // Lock must be released after failure so subsequent request can run
        internal.ensureFreshToken = async () => {};
        await assert.rejects(async () => runner.sendRequest('pop'), /AI backend offline/);
    });

    it('surfaces pause/resume/next/previous error messages in state.status and manages auto-loop timers', async () => {
        const runner = new (DJRunner as unknown as { new(cfg: CLIConfig, token: string): DJRunner })(
            { ...baseConfig },
            'valid_token'
        );
        const internal = runner as unknown as {
            djCore: {
                pause: () => Promise<{ ok: boolean; error?: { message: string } }>;
                resume: () => Promise<{ ok: boolean; error?: { message: string } }>;
                next: () => Promise<{ ok: boolean; error?: { message: string } }>;
                previous: () => Promise<{ ok: boolean; error?: { message: string } }>;
                getLastPlayTime: () => number;
                getPlaybackState: () => Promise<null>;
                processDJLoop: () => Promise<void>;
            };
            ensureFreshToken: () => Promise<void>;
        };
        internal.ensureFreshToken = async () => {};
        internal.djCore.getLastPlayTime = () => 0;

        internal.djCore.pause = async () => ({ ok: false, error: { message: 'Pause failed (403)' } });
        await runner.pause();
        assert.strictEqual(runner.getState().status, '⚠️ Pause failed (403)');

        internal.djCore.resume = async () => ({ ok: false, error: { message: 'Resume failed (404)' } });
        await runner.resume();
        assert.strictEqual(runner.getState().status, '⚠️ Resume failed (404)');

        internal.djCore.next = async () => ({ ok: false, error: { message: 'Next failed (429)' } });
        await runner.next();
        assert.strictEqual(runner.getState().status, '⚠️ Next failed (429)');

        internal.djCore.previous = async () => ({ ok: false, error: { message: 'Prev failed (500)' } });
        await runner.previous();
        assert.strictEqual(runner.getState().status, '⚠️ Prev failed (500)');

        // Auto-loop lifecycle: starts and cleanly stops intervals
        let pollCount = 0;
        let djLoopCount = 0;
        internal.djCore.getPlaybackState = async () => {
            pollCount++;
            return null;
        };
        internal.djCore.processDJLoop = async () => {
            djLoopCount++;
        };
        runner.startAutoLoop(25, 20);
        await new Promise((r) => setTimeout(r, 70));
        runner.stopAutoLoop();
        const pollsAfterStop = pollCount;
        const loopsAfterStop = djLoopCount;
        assert.ok(pollsAfterStop >= 1);
        assert.ok(loopsAfterStop >= 1);
        await new Promise((r) => setTimeout(r, 50));
        assert.strictEqual(pollCount, pollsAfterStop);
        assert.strictEqual(djLoopCount, loopsAfterStop);
    });

    it('formats CLI track durations and progress bars across boundary values', () => {
        assert.strictEqual(formatDuration(0), '0:00');
        assert.strictEqual(formatDuration(-5000), '0:00');
        assert.strictEqual(formatDuration(999), '0:00');
        assert.strictEqual(formatDuration(65_000), '1:05');
        assert.strictEqual(formatDuration(3_665_000), '61:05');
        assert.strictEqual(formatDuration(Number.NaN), '0:00');

        assert.strictEqual(renderProgressBar(1000, 0, 10), '──────────');
        assert.strictEqual(renderProgressBar(1000, -5, 10), '──────────');
        assert.strictEqual(renderProgressBar(0, 1000, 10), '░░░░░░░░░░');
        assert.strictEqual(renderProgressBar(500, 1000, 10), '█████░░░░░');
        assert.strictEqual(renderProgressBar(1500, 1000, 10), '██████████');
        assert.strictEqual(renderProgressBar(-200, 1000, 10), '░░░░░░░░░░');
    });
});
