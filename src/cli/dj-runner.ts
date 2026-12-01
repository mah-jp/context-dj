import './init-env';
import { DJCore, Track } from '../lib/dj-core';
import { ScheduleItem } from '../lib/types';
import { CLIConfig, loadConfig, saveConfig } from './config';
import { getValidSpotifyToken } from './auth';
import { PlaybackConvergenceController } from '../lib/playback-sync';
import { generateTrackKey, resolveSessionPlaybackDisplay } from '../lib/dj-utils';

export interface DJRunnerState {
    status: string;
    playbackState: SpotifyApi.CurrentPlaybackResponse | null;
    currentTrack: Track | null;
    schedule: ScheduleItem[];
    currentThought: string | null;
    logs: string[];
    devices: SpotifyApi.UserDevice[];
    activeDevice: SpotifyApi.UserDevice | null;
}

export type StateListener = (state: DJRunnerState) => void;

export function formatDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return '0:00';
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

export function renderProgressBar(currentMs: number, totalMs: number, width = 28): string {
    const safeWidth = Math.max(1, Math.floor(width));
    if (!Number.isFinite(totalMs) || totalMs <= 0) return '─'.repeat(safeWidth);
    const safeCurrent = Number.isFinite(currentMs) ? currentMs : 0;
    const ratio = Math.min(1, Math.max(0, safeCurrent / totalMs));
    const filled = Math.round(ratio * safeWidth);
    const empty = Math.max(0, safeWidth - filled);
    return '█'.repeat(filled) + '░'.repeat(empty);
}

export class DJRunner {
    private djCore: DJCore;
    private config: CLIConfig;
    private state: DJRunnerState;
    private listeners = new Set<StateListener>();
    private loopTimer: NodeJS.Timeout | null = null;
    private pollTimer: NodeJS.Timeout | null = null;
    private convergence = new PlaybackConvergenceController();
    private isProcessing = false;

    private constructor(config: CLIConfig, token: string) {
        this.config = config;
        this.djCore = new DJCore(token);
        this.djCore.initAI(config.aiProvider, config.aiApiKey, config.aiModel);
        if (config.personalContext) {
            this.djCore.updateConfig({ personalPreference: config.personalContext });
        }

        const initialSnapshot = this.djCore.getStateSnapshot();
        this.state = {
            status: 'Initialized',
            playbackState: null,
            currentTrack: null,
            schedule: initialSnapshot.schedule,
            currentThought: initialSnapshot.currentThought,
            logs: initialSnapshot.logs,
            devices: [],
            activeDevice: null,
        };

        // Attach DJ state, log, error, and playback hooks
        this.djCore.subscribe((snapshot) => {
            this.updateState({
                status: snapshot.status,
                schedule: snapshot.schedule,
                currentThought: snapshot.currentThought ?? null,
            });
        });
        this.djCore.subscribeLogs((logs) => {
            this.updateState({ logs });
        });
        this.djCore.subscribeErrors((errMsg, errInfo) => {
            this.updateState({ status: `⚠️ ${errMsg}` });
            if (errInfo?.category === 'auth_expired') {
                void this.ensureFreshToken().catch((err) => {
                    console.error('[DJRunner] Token refresh after 401 failed:', err);
                });
            }
        });
        this.djCore.setOnTracksPlayedCallback((tracks) => {
            if (tracks.length > 0) {
                const first = tracks[0];
                this.updateState({
                    currentTrack: first,
                    playbackState: {
                        ...(this.state.playbackState || {}),
                        is_playing: true,
                        item: first,
                    } as SpotifyApi.CurrentPlaybackResponse,
                });
                void this.convergence.syncUntilConverged(
                    {
                        expectedTrackUri: first.uri,
                        expectedTrackKey: generateTrackKey(first),
                        expectedIsPlaying: true,
                    },
                    () => this.pollPlayback()
                );
            }
        });
    }

    static async create(customConfig?: CLIConfig): Promise<DJRunner> {
        const config = customConfig || loadConfig();
        if (!config) {
            throw new Error('No configuration found. Please run context-dj setup first.');
        }

        const token = await getValidSpotifyToken(config);
        const runner = new DJRunner(config, token);
        await runner.refreshDevices();
        return runner;
    }

    subscribe(listener: StateListener): () => void {
        this.listeners.add(listener);
        listener(this.state);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private updateState(updates: Partial<DJRunnerState>) {
        this.state = { ...this.state, ...updates };
        this.listeners.forEach((listener) => {
            try {
                listener(this.state);
            } catch (e) {
                console.error('[DJRunner] Listener error:', e);
            }
        });
    }

    getState(): DJRunnerState {
        return this.state;
    }

    addExternalLog(message: string) {
        const timestamp = new Date().toLocaleTimeString();
        const formatted = `[${timestamp}] ${message}`;
        const newLogs = [formatted, ...this.state.logs.slice(0, 99)];
        this.updateState({ logs: newLogs });
    }

    async refreshDevices(): Promise<SpotifyApi.UserDevice[]> {
        try {
            const devices = await this.djCore.getDevices();
            const active =
                devices.find((d) => d.is_active) ||
                (this.config.defaultDeviceId ? devices.find((d) => d.id === this.config.defaultDeviceId) : undefined) ||
                devices[0] ||
                null;
            if (active && active.id && !active.is_active) {
                await this.djCore.setActiveDevice(active.id);
            }
            this.updateState({ devices, activeDevice: active });
            return devices;
        } catch (e) {
            console.error('[DJRunner] Failed to fetch devices:', e);
            return [];
        }
    }

    async selectDevice(deviceId: string) {
        this.config.defaultDeviceId = deviceId;
        saveConfig({ defaultDeviceId: deviceId });
        await this.djCore.setActiveDevice(deviceId);
        const devices = await this.djCore.getDevices();
        const updatedDevices = devices.length > 0 ? devices : this.state.devices;
        const selected = updatedDevices.find((d) => d.id === deviceId) || null;
        this.updateState({
            devices: updatedDevices,
            activeDevice: selected,
        });
    }

    async sendRequest(userPrompt: string): Promise<ScheduleItem[]> {
        if (this.isProcessing) {
            throw new Error('Already processing a music request. Please wait a moment.');
        }

        this.isProcessing = true;
        this.updateState({ status: 'Thinking & Curating Schedule... (AI選曲中...)' });

        try {
            await this.ensureFreshToken();
            const prevSchedule = typeof this.djCore.getSchedule === 'function' ? this.djCore.getSchedule() : [];
            const prevStatus = this.djCore.getDJStatus();
            const prevCurrentQuery = prevStatus?.currentQuery ?? null;
            const wasSessionActive =
                typeof this.djCore.isSessionPlaybackActive === 'function'
                    ? this.djCore.isSessionPlaybackActive()
                    : false;

            const schedule = await this.djCore.createSchedule(userPrompt, this.config.personalContext);
            const djStatus = this.djCore.getDJStatus();

            this.updateState({
                schedule,
                currentThought: djStatus.currentThought,
                logs: this.djCore.getProcessLog(),
            });

            const preserveCurrentPlayback =
                typeof this.djCore.shouldPreservePlaybackAfterScheduleChange === 'function' &&
                this.djCore.shouldPreservePlaybackAfterScheduleChange(
                    prevSchedule,
                    prevCurrentQuery,
                    wasSessionActive
                );

            // Trigger immediate playback for newly calculated schedule (or preserve active playback if only future slots changed)
            if (!preserveCurrentPlayback) {
                this.updateState({ status: 'Searching tracks & starting playback... (再生準備中...)' });
            }
            await this.djCore.processDJLoop(false, !preserveCurrentPlayback);

            const snap = this.djCore.getStateSnapshot();
            const latestStatus = snap.status;
            const aiWarning =
                typeof snap.lastError === 'string' &&
                snap.lastError.startsWith('AI選曲フィルタリングに失敗')
                    ? `⚠️ ${snap.lastError}`
                    : null;
            this.updateState({
                status:
                    latestStatus.startsWith('⏰') || latestStatus.startsWith('⚠️')
                        ? latestStatus
                        : aiWarning ?? 'Playing',
                logs: this.djCore.getProcessLog(),
            });

            // Immediately poll playback
            await this.pollPlayback();

            return schedule;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.updateState({
                status: `Error: ${message}`,
                logs: this.djCore.getProcessLog(),
            });
            throw error;
        } finally {
            this.isProcessing = false;
        }
    }

    async pollPlayback(): Promise<SpotifyApi.CurrentPlaybackResponse | null> {
        try {
            const playback = await this.djCore.getPlaybackState();
            const guard = this.convergence.inspectState(playback);
            const isSessionActive = this.djCore.isSessionPlaybackActive();
            const sessionCache = this.djCore.getSessionCache();
            const {
                currentTrackItem,
                isForeignOrIdleInSession,
            } = resolveSessionPlaybackDisplay({
                playbackState: playback,
                isSessionActive,
                hasConfirmedPlayback: this.djCore.hasConfirmedPlayback(),
                isBatchExhausted: sessionCache.isBatchExhausted(),
                sessionTracks: sessionCache.getSessionTracks(),
                sessionStartIndex: sessionCache.getSessionStartIndex(),
                previousDisplayedTrack: this.state.currentTrack,
                findTrackIndexInSession: (t) => this.djCore.findTrackIndexInSession(t),
                isKnownRefillCarryoverTrack: (t) => sessionCache.isKnownRefillCarryoverTrack(t),
            });
            const isNonTrackMedia = Boolean(
                playback &&
                ((playback.item && playback.item.type !== 'track') ||
                    (playback.currently_playing_type &&
                        playback.currently_playing_type !== 'track' &&
                        playback.currently_playing_type !== 'unknown'))
            );
            const track = guard.suppressTrackUpdate
                ? this.state.currentTrack
                : (currentTrackItem ?? (isNonTrackMedia ? null : this.state.currentTrack));
            const effectivePlayback = guard.suppressPlayStateUpdate && playback && this.state.playbackState
                ? { ...playback, is_playing: this.state.playbackState.is_playing }
                : isForeignOrIdleInSession && playback
                    ? { ...playback, is_playing: false }
                    : playback;
            const nextActiveDevice =
                !guard.suppressDeviceUpdate && playback?.device && !playback.__optimisticFallback
                    ? playback.device
                    : this.state.activeDevice;
            const djStatus = this.djCore.getDJStatus();

            this.updateState({
                playbackState: effectivePlayback,
                currentTrack: track,
                activeDevice: nextActiveDevice,
                currentThought: djStatus.currentThought ?? null,
                logs: this.djCore.getProcessLog(),
            });
            return playback;
        } catch {
            // Ignore minor transient poll errors
            return null;
        }
    }

    startAutoLoop(loopIntervalMs = 30000, pollIntervalMs = 3000) {
        this.stopAutoLoop();

        // 1. Playback status poll (quick interval for progress & title)
        this.pollTimer = setInterval(async () => {
            await this.pollPlayback();
        }, pollIntervalMs);

        // 2. DJ Core check & auto-refill loop (checks schedule transition and empty queues)
        this.loopTimer = setInterval(async () => {
            if (this.isProcessing) return;
            try {
                await this.ensureFreshToken();
                await this.djCore.processDJLoop(true);
            } catch (e) {
                console.error('[DJRunner] Background loop error:', e);
            }
        }, loopIntervalMs);
    }

    stopAutoLoop() {
        this.convergence.cancel();
        if (this.loopTimer) {
            clearInterval(this.loopTimer);
            this.loopTimer = null;
        }
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    private async ensureFreshToken() {
        const freshToken = await getValidSpotifyToken(this.config);
        this.djCore.updateAccessToken(freshToken);
    }

    // Playback control delegates
    async pause() {
        const res = await this.djCore.pause();
        if (res.ok) {
            await this.convergence.syncUntilConverged(
                { expectedIsPlaying: false },
                () => this.pollPlayback()
            );
        } else if (res.error?.message) {
            this.updateState({ status: `⚠️ ${res.error.message}` });
        }
    }

    async resume() {
        const playTimeBefore = this.djCore.getLastPlayTime();
        const res = await this.djCore.resume();
        if (res.ok && this.djCore.getLastPlayTime() === playTimeBefore) {
            await this.convergence.syncUntilConverged(
                { expectedIsPlaying: true },
                () => this.pollPlayback()
            );
        } else if (!res.ok && res.error?.message) {
            this.updateState({ status: `⚠️ ${res.error.message}` });
        }
    }

    async togglePlay() {
        if (this.state.playbackState?.is_playing) {
            await this.pause();
        } else {
            await this.resume();
        }
    }

    async next() {
        const departedUri = this.state.currentTrack?.uri || null;
        const playTimeBefore = this.djCore.getLastPlayTime();
        const res = await this.djCore.next();
        if (res.ok && this.djCore.getLastPlayTime() === playTimeBefore) {
            await this.convergence.syncUntilConverged(
                { departedTrackUri: departedUri },
                () => this.pollPlayback()
            );
        } else if (!res.ok && res.error?.message) {
            this.updateState({ status: `⚠️ ${res.error.message}` });
        }
    }

    async previous() {
        const departedUri = this.state.currentTrack?.uri || null;
        const departedProgressMs = this.state.playbackState?.progress_ms ?? null;
        const playTimeBefore = this.djCore.getLastPlayTime();
        const res = await this.djCore.previous();
        if (res.ok && this.djCore.getLastPlayTime() === playTimeBefore) {
            await this.convergence.syncUntilConverged(
                {
                    departedTrackUri: departedUri,
                    departedProgressMs,
                    allowSameTrackRewind: true,
                },
                () => this.pollPlayback()
            );
        } else if (!res.ok && res.error?.message) {
            this.updateState({ status: `⚠️ ${res.error.message}` });
        }
    }
}
