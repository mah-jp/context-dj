'use client';

import React, { createContext, useContext, useEffect, useState, useRef, useCallback, useMemo, ReactNode } from 'react';
import { DJCore } from '../lib/dj-core';
import { SpotifyAuth } from '../lib/spotify-auth';
import { STORAGE_KEYS, PLAYBACK_CONSTANTS } from '../lib/constants';
import { AIProvider, ScheduleItem, SpotifyApiErrorInfo, SpotifyControlResult, Track } from '../lib/types';
import { getStorageItem, removeStorageItem, getStoredJSON, setStoredJSON } from '../lib/storage';
import { useDJPollingLoops } from '../hooks/useDJPollingLoops';
import { useIsHydrated } from '../hooks/useIsHydrated';
import { PlaybackConvergenceController } from '../lib/playback-sync';
import {
    hasActiveBrowserUserGesture,
    isMobileBrowserEnvironment,
    isMobileSpotifyDevice,
    shouldSuppressBackgroundKeepAlive,
} from '../lib/spotify-player-client';
import {
    generateTrackKey,
    getScheduleItemSignature,
    isWaitingForScheduleStart,
    resolveScheduleThought,
    resolveSessionPlaybackDisplay,
} from '../lib/dj-utils';
import {
    SetupStatus,
    ResolvedAIConfig,
    CrossTabStorageAction,
    MobileWakeSequenceTarget,
    RunMobileSpotifyWakeOptions,
    resolveAIConfigFromStorage,
    computeSetupStatus,
    shouldShowOnboarding,
    applyStoredConfigToDJ,
    shouldRetainPendingMobileWake,
    runMobileSpotifyWakeSequence,
    isSameTrackDisplay,
    resolveDisplayedDeviceName,
    classifyStorageEventAction,
    isSameDeviceList,
    isDJBusyStatus,
    formatShareText,
    formatScheduleRecallText,
} from '../lib/player-helpers';

export type {
    SetupStatus,
    ResolvedAIConfig,
    CrossTabStorageAction,
    MobileWakeSequenceTarget,
    RunMobileSpotifyWakeOptions,
};

export {
    resolveAIConfigFromStorage,
    computeSetupStatus,
    shouldShowOnboarding,
    applyStoredConfigToDJ,
    shouldRetainPendingMobileWake,
    runMobileSpotifyWakeSequence,
    isSameTrackDisplay,
    resolveDisplayedDeviceName,
    classifyStorageEventAction,
    isSameDeviceList,
    isDJBusyStatus,
    formatShareText,
    formatScheduleRecallText,
};

export interface ReloadPlayerConfigDeps {
    getDJ: () => DJCore | null;
    stopBackgroundKeepAlive: () => void;
    setSetupStatus: (setup: SetupStatus) => void;
    setNeedsOnboarding: (needs: boolean) => void;
    setAuthorized: (authorized: boolean) => void;
    setError: (error: string | null) => void;
    setStatus: (updater: string | ((prev: string) => string)) => void;
    clearPendingAIWarning: () => void;
    attachDJInstance: (token: string) => void;
    resetLoggedOutState: (nextSetup: SetupStatus, nextStatus: string) => void;
    onAIConfigChanged?: () => void;
}

/**
 * Synchronizes stored Spotify/AI configuration into the active DJ instance and auth state.
 * When a token refresh is required and a DJ instance already exists, AI config and errors
 * are synchronized synchronously before awaiting the network refresh.
 */
export function runPlayerConfigReload(deps: ReloadPlayerConfigDeps): Promise<void> | undefined {
    if (getStorageItem(STORAGE_KEYS.BACKGROUND_KEEP_ALIVE) !== 'true') {
        deps.stopBackgroundKeepAlive();
    }
    const storedClientId = getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '').trim();
    const nextSetup = computeSetupStatus();
    deps.setSetupStatus(nextSetup);

    if (!storedClientId) {
        deps.resetLoggedOutState(nextSetup, 'Please configure settings first.');
        return;
    }

    const isAuth = SpotifyAuth.isAuthenticated();
    const token = SpotifyAuth.getAccessToken();
    if (isAuth && token) {
        deps.setAuthorized(true);
        deps.setNeedsOnboarding(shouldShowOnboarding({
            setupStatus: nextSetup,
            authorized: true,
            isAuthPending: false,
        }));
        deps.attachDJInstance(token);
        deps.getDJ()?.clearLastError({ resetWarningStatus: true });
        deps.onAIConfigChanged?.();
        deps.clearPendingAIWarning();
        deps.setError(null);
        deps.setStatus(prev => (
            prev === 'connect_needed' ||
            prev === 'Please configure settings first.' ||
            prev.startsWith('⚠️')
                ? 'Ready'
                : prev
        ));
        return;
    }

    const hasRefreshToken = Boolean(getStorageItem(STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN, '').trim());
    if (hasRefreshToken) {
        const existingDJ = deps.getDJ();
        if (existingDJ) {
            applyStoredConfigToDJ(existingDJ);
            existingDJ.clearLastError({ resetWarningStatus: true });
        }
        deps.onAIConfigChanged?.();
        deps.clearPendingAIWarning();
        deps.setError(null);
        deps.setStatus(prev => (
            prev === 'connect_needed' ||
            prev === 'Please configure settings first.' ||
            prev.startsWith('⚠️')
                ? 'Ready'
                : prev
        ));
        deps.setNeedsOnboarding(shouldShowOnboarding({
            setupStatus: nextSetup,
            authorized: false,
            isAuthPending: true,
        }));
        return SpotifyAuth.refreshToken(storedClientId)
            .then((refreshed) => {
                const latestSetup = computeSetupStatus();
                deps.setSetupStatus(latestSetup);
                if (refreshed) {
                    deps.setAuthorized(true);
                    deps.setNeedsOnboarding(shouldShowOnboarding({
                        setupStatus: latestSetup,
                        authorized: true,
                        isAuthPending: false,
                    }));
                    deps.attachDJInstance(refreshed);
                    deps.getDJ()?.clearLastError({ resetWarningStatus: true });
                    deps.onAIConfigChanged?.();
                    deps.clearPendingAIWarning();
                    deps.setError(null);
                    deps.setStatus(prev => (
                        prev === 'connect_needed' ||
                        prev === 'Please configure settings first.' ||
                        prev.startsWith('⚠️')
                            ? 'Ready'
                            : prev
                    ));
                } else {
                    SpotifyAuth.logout();
                    deps.resetLoggedOutState(latestSetup, 'connect_needed');
                }
            })
            .catch((err) => {
                console.error('Config reload token refresh failed:', err);
                const latestSetup = computeSetupStatus();
                deps.setSetupStatus(latestSetup);
                const message =
                    err instanceof Error && err.message.trim()
                        ? err.message
                        : 'Failed to refresh Spotify session. Please reconnect. (Spotifyセッションの更新に失敗しました。再ログインしてください)';
                SpotifyAuth.logout();
                deps.resetLoggedOutState(latestSetup, 'connect_needed');
                deps.setError(message);
            });
    }

    deps.resetLoggedOutState(nextSetup, 'connect_needed');
    return;
}

const EMPTY_SCHEDULE: ScheduleItem[] = [];
const PLAYER_NOT_READY_MESSAGE =
    'Spotify player is not ready yet. Please log in or wait for initialization. (プレイヤーの準備ができていません。ログイン状態を確認してください)';

export interface PlayerLogsContextType {
    logs: string[];
}

export interface PlayerQueueScheduleContextType {
    queue: Track[];
    schedule: ScheduleItem[];
    setSchedule: (s: ScheduleItem[]) => void;
    handleRemoveScheduleItem: (index: number) => void;
}

export interface PlayerPlaybackContextType {
    status: string;
    currentTrack: Track | null;
    isPlaying: boolean;
    isPlayPending: boolean;
    deviceName: string;
    devices: SpotifyApi.UserDevice[];
    currentQuery: string | null;
    currentThought: string | null;
    error: string | null;
    mobileWakeRequired: boolean;
}

export interface PlayerActionsContextType {
    djCore: DJCore | null;
    authorized: boolean;
    needsOnboarding: boolean;
    setupStatus: SetupStatus;
    aiConfigSummary?: { provider: AIProvider; model: string } | null;
    setStatus: (s: string) => void;
    setSchedule: (s: ScheduleItem[]) => void;
    refreshDevices: () => Promise<void>;
    setDevice: (deviceId: string) => Promise<void>;
    handleNext: () => Promise<void>;
    handlePrev: () => Promise<void>;
    handleTogglePlay: () => Promise<void>;
    handleWakeSpotify: () => Promise<void>;
    handlePlayQueueIndex: (index: number) => Promise<void>;
    handleRemoveScheduleItem: (index: number) => void;
    clearError: () => void;
    startBackgroundKeepAlive: () => void;
    syncUIState: (options?: { forceAll?: boolean }) => Promise<SpotifyApi.CurrentPlaybackResponse | null>;
    reloadConfig: () => void;
}

export type PlayerContextType =
    PlayerActionsContextType &
    PlayerPlaybackContextType &
    PlayerQueueScheduleContextType &
    PlayerLogsContextType;

const PlayerLogsContext = createContext<PlayerLogsContextType | undefined>(undefined);
const PlayerQueueScheduleContext = createContext<PlayerQueueScheduleContextType | undefined>(undefined);
const PlayerPlaybackContext = createContext<PlayerPlaybackContextType | undefined>(undefined);
const PlayerActionsContext = createContext<PlayerActionsContextType | undefined>(undefined);

export function PlayerProvider({ children }: { children: ReactNode }) {
    const isHydrated = useIsHydrated();
    const [authorized, setAuthorized] = useState(false);
    const [djCore, setDjCore] = useState<DJCore | null>(null);
    const [status, setStatus] = useState('Initializing...');

    const [currentTrack, setCurrentTrack] = useState<Track | null>(() => {
        if (typeof window !== 'undefined') {
            return getStoredJSON<Track | null>(STORAGE_KEYS.DJ_CURRENT_PLAYING_TRACK, null);
        }
        return null;
    });
    const [isPlaying, setIsPlaying] = useState(false);
    const [deviceName, setDeviceName] = useState('');
    const [schedule, setScheduleState] = useState<ScheduleItem[]>(() => {
        if (typeof window !== 'undefined') {
            return getStoredJSON<ScheduleItem[]>(STORAGE_KEYS.DJ_SCHEDULE, []);
        }
        return [];
    });
    const [currentQuery, setCurrentQuery] = useState<string | null>(() => {
        if (typeof window !== 'undefined') {
            return getStorageItem(STORAGE_KEYS.DJ_LAST_QUERY, '') || null;
        }
        return null;
    });
    const [currentThought, setCurrentThought] = useState<string | null>(() => {
        if (typeof window !== 'undefined') {
            const savedSchedule = getStoredJSON<ScheduleItem[]>(STORAGE_KEYS.DJ_SCHEDULE, []);
            const savedQuery = getStorageItem(STORAGE_KEYS.DJ_LAST_QUERY, '') || null;
            return resolveScheduleThought(savedSchedule, savedQuery);
        }
        return null;
    });
    const [needsOnboarding, setNeedsOnboarding] = useState(false);
    const [setupStatus, setSetupStatus] = useState<SetupStatus>(() => computeSetupStatus());
    const [aiConfigSummary, setAiConfigSummary] = useState<{ provider: AIProvider; model: string } | null>(null);
    const [queue, setQueue] = useState<Track[]>([]);
    const [devices, setDevices] = useState<SpotifyApi.UserDevice[]>([]);
    const [djLogs, setDjLogs] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [mobileWakeRequired, setMobileWakeRequired] = useState<boolean>(false);
    const [isPlayPending, setIsPlayPending] = useState<boolean>(false);

    const djRef = useRef<DJCore | null>(null);
    const detachDJSubscriptionsRef = useRef<(() => void) | null>(null);
    const convergenceRef = useRef<PlaybackConvergenceController>(new PlaybackConvergenceController());
    const backgroundAudioRef = useRef<HTMLAudioElement | null>(null);
    const lastTrackUriRef = useRef<string | null>(currentTrack?.uri || null);
    const currentTrackRef = useRef<Track | null>(currentTrack);
    const isPlayingRef = useRef<boolean>(false);
    const isPlayPendingRef = useRef<boolean>(false);
    const deviceNameRef = useRef<string>('');
    const lastProgressMsRef = useRef<number | null>(null);
    const isRefreshingTokenRef = useRef<boolean>(false);
    const lastSessionActiveRef = useRef<boolean | null>(null);
    const lastDevicesFetchRef = useRef<number>(0);
    const lastQueueSyncPlayTimeRef = useRef<number>(0);
    const lastSyncedSessionVersionRef = useRef<number>(0);
    const queueLengthRef = useRef<number>(0);
    const queueRef = useRef<Track[]>([]);
    const hasInitialQueueSyncRef = useRef<boolean>(false);
    const devicesRef = useRef<SpotifyApi.UserDevice[]>([]);
    const hadPlaybackDeviceRef = useRef<boolean>(false);
    const wakeSeqIdRef = useRef<number>(0);
    const pendingMobileWakeTimestampRef = useRef<number>(0);
    const lastWakeTapTimeRef = useRef<number>(0);
    const playToggleSeqRef = useRef<number>(0);
    const pendingAIWarningRef = useRef<string | null>(null);

    const updateIsPlayPending = useCallback((next: boolean) => {
        isPlayPendingRef.current = next;
        setIsPlayPending(next);
    }, []);

    const updateIsPlaying = useCallback((next: boolean) => {
        isPlayingRef.current = next;
        setIsPlaying(next);
        if (next) {
            isPlayPendingRef.current = false;
            setIsPlayPending(false);
        }
    }, []);

    const updateDeviceName = useCallback((next: string) => {
        deviceNameRef.current = next;
        setDeviceName(next);
    }, []);

    const persistPlayingTrack = useCallback((track: Track | null, updateSessionCache: boolean = true) => {
        if (updateSessionCache && djRef.current) {
            djRef.current.getSessionCache().setLastPlayingTrack(track, true);
        } else if (track) {
            setStoredJSON(STORAGE_KEYS.DJ_CURRENT_PLAYING_TRACK, track);
        }
    }, []);

    const setSchedule = useCallback((nextSchedule: ScheduleItem[]) => {
        setScheduleState(nextSchedule);
        if (djRef.current) {
            if (djRef.current.getSchedule() !== nextSchedule) {
                djRef.current.setSchedule(nextSchedule, true);
            }
        } else {
            setStoredJSON(STORAGE_KEYS.DJ_SCHEDULE, nextSchedule);
        }
    }, []);

    const updateQueueState = useCallback((nextQueue: Track[]) => {
        queueRef.current = nextQueue;
        queueLengthRef.current = nextQueue.length;
        setQueue(prev => {
            if (
                prev.length === nextQueue.length &&
                prev.every((t, i) => isSameTrackDisplay(t, nextQueue[i]))
            ) {
                return prev;
            }
            return nextQueue;
        });
    }, []);

    const updateDevicesState = useCallback((nextDevices: SpotifyApi.UserDevice[]) => {
        devicesRef.current = nextDevices;
        setDevices(prev => (isSameDeviceList(prev, nextDevices) ? prev : nextDevices));
    }, []);

    const stopBackgroundKeepAlive = useCallback(() => {
        if (backgroundAudioRef.current) {
            const audio = backgroundAudioRef.current;
            backgroundAudioRef.current = null;
            try {
                audio.pause();
                audio.currentTime = 0;
                audio.src = '';
                if (typeof audio.load === 'function') {
                    audio.load();
                }
            } catch {
                // Ignore audio cleanup errors
            }
            console.log("🔇 Background Keep-Alive Audio Stopped");
        }
    }, []);

    const cancelPendingMobileWake = useCallback(() => {
        wakeSeqIdRef.current++;
        playToggleSeqRef.current++;
        pendingMobileWakeTimestampRef.current = 0;
        lastWakeTapTimeRef.current = 0;
        updateIsPlayPending(false);
        djRef.current?.setMobileWakeInProgress(false);
    }, [updateIsPlayPending]);

    const syncAIConfigSummary = useCallback(() => {
        const next = djRef.current?.getAIConfigSummary() ?? null;
        setAiConfigSummary((prev) =>
            prev?.provider === next?.provider && prev?.model === next?.model ? prev : next
        );
    }, []);

    const resetLoggedOutState = useCallback((nextSetup: SetupStatus, nextStatus: string) => {
        pendingAIWarningRef.current = null;
        cancelPendingMobileWake();
        setMobileWakeRequired(false);
        stopBackgroundKeepAlive();
        convergenceRef.current.cancel();
        if (detachDJSubscriptionsRef.current) {
            detachDJSubscriptionsRef.current();
            detachDJSubscriptionsRef.current = null;
        }
        djRef.current = null;
        setDjCore(null);
        setAiConfigSummary(null);
        updateIsPlaying(false);
        updateDeviceName('');
        hadPlaybackDeviceRef.current = false;
        updateDevicesState([]);
        updateQueueState([]);
        currentTrackRef.current = null;
        setCurrentTrack(null);
        lastTrackUriRef.current = null;
        setAuthorized(false);
        setStatus(nextStatus);
        setNeedsOnboarding(shouldShowOnboarding({
            setupStatus: nextSetup,
            authorized: false,
            isAuthPending: false,
        }));
    }, [cancelPendingMobileWake, stopBackgroundKeepAlive, updateIsPlaying, updateDeviceName, updateDevicesState, updateQueueState]);

    const handleAuthExpired = useCallback(() => {
        if (isRefreshingTokenRef.current) return;
        const clientId = getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '').trim();
        const nextSetup = computeSetupStatus();
        setSetupStatus(nextSetup);
        if (!clientId) {
            SpotifyAuth.logout();
            resetLoggedOutState(nextSetup, 'connect_needed');
            return;
        }
        isRefreshingTokenRef.current = true;
        void SpotifyAuth.refreshToken(clientId)
            .then((refreshed) => {
                if (refreshed) {
                    djRef.current?.updateAccessToken(refreshed);
                } else {
                    SpotifyAuth.logout();
                    resetLoggedOutState(computeSetupStatus(), 'connect_needed');
                }
            })
            .finally(() => {
                isRefreshingTokenRef.current = false;
            });
    }, [resetLoggedOutState]);

    const syncUIState = useCallback(async (options?: { forceAll?: boolean }) => {
        if (!djRef.current) return null;
        const forceAll = options?.forceAll ?? false;

        try {
            // 1. Fetch playback state first to determine the exact currently playing track & progress
            const playbackState = await djRef.current.getPlaybackState();
            const guard = convergenceRef.current.inspectState(playbackState);

            if (playbackState && !playbackState.__optimisticFallback && typeof playbackState.progress_ms === 'number') {
                lastProgressMsRef.current = playbackState.progress_ms;
            }

            const isSessionActive = typeof djRef.current.isSessionPlaybackActive === 'function'
                ? djRef.current.isSessionPlaybackActive()
                : false;
            const sessionCache = djRef.current.getSessionCache();
            const currentDj = djRef.current;
            const {
                currentTrackItem,
                isForeignOrIdleInSession,
                effectiveIsPlaying,
                shouldPersistSessionTrack,
                shouldUpdateSessionCache,
            } = resolveSessionPlaybackDisplay({
                playbackState,
                isSessionActive,
                hasConfirmedPlayback:
                    typeof currentDj.hasConfirmedPlayback === 'function'
                        ? currentDj.hasConfirmedPlayback()
                        : sessionCache.getHasConfirmedSessionPlayback(),
                isBatchExhausted: sessionCache.isBatchExhausted(),
                sessionTracks: sessionCache.getSessionTracks(),
                sessionStartIndex: sessionCache.getSessionStartIndex(),
                previousDisplayedTrack: currentTrackRef.current,
                findTrackIndexInSession: (t) => currentDj.findTrackIndexInSession(t),
                isKnownRefillCarryoverTrack: (t) => sessionCache.isKnownRefillCarryoverTrack(t),
            });

            const currentTrackUri = currentTrackItem?.uri || null;
            const trackChanged = !guard.suppressTrackUpdate && currentTrackUri !== lastTrackUriRef.current;
            if (trackChanged) {
                lastTrackUriRef.current = currentTrackUri;
            }

            const sessionModeChanged = !guard.suppressTrackUpdate &&
                lastSessionActiveRef.current !== null &&
                isSessionActive !== lastSessionActiveRef.current;
            if (!guard.suppressTrackUpdate) {
                lastSessionActiveRef.current = isSessionActive;
            }

            // 2. Conditionally fetch Queue (skip overwriting optimistic queue if track is still in stale transition)
            const lastPlayTime = typeof djRef.current.getLastPlayTime === 'function' ? djRef.current.getLastPlayTime() : 0;
            const newPlayOccurred = lastPlayTime > lastQueueSyncPlayTimeRef.current;
            const currentSessionVersion = sessionCache.getSessionVersion();
            const sessionTracksChanged = currentSessionVersion !== lastSyncedSessionVersionRef.current;
            const shouldFetchQueue = !guard.suppressTrackUpdate && (
                forceAll || trackChanged || sessionModeChanged || !hasInitialQueueSyncRef.current || newPlayOccurred || sessionTracksChanged
            );
            let queuePromise: Promise<Track[]> | null = null;
            if (shouldFetchQueue) {
                queuePromise = djRef.current.getQueue(currentTrackItem);
            }

            // 3. Conditionally fetch Devices (also refresh promptly when a live device disappears from playbackState,
            //    e.g. Android 17 Cached App Freezer froze background Spotify even after an idle is_active=false poll)
            const now = Date.now();
            const hasLivePlaybackDevice = Boolean(
                playbackState?.device && !playbackState.__optimisticFallback
            );
            const playbackDeviceJustVanished = Boolean(
                !playbackState?.__optimisticFallback &&
                hadPlaybackDeviceRef.current &&
                !hasLivePlaybackDevice
            );
            hadPlaybackDeviceRef.current = hasLivePlaybackDevice;
            const activeDeviceVanishedFromPlayback = Boolean(
                playbackDeviceJustVanished ||
                (
                    !playbackState?.device &&
                    devicesRef.current.some(d => d.is_active) &&
                    now - lastDevicesFetchRef.current > 3000
                )
            );
            const shouldFetchDevices =
                forceAll ||
                devicesRef.current.length === 0 ||
                activeDeviceVanishedFromPlayback ||
                (now - lastDevicesFetchRef.current > PLAYBACK_CONSTANTS.DEVICE_REFRESH_INTERVAL_MS);
            let devicesPromise: Promise<SpotifyApi.UserDevice[]> | null = null;
            if (shouldFetchDevices) {
                devicesPromise = djRef.current.getDevices();
                lastDevicesFetchRef.current = now;
            }

            if (queuePromise) {
                const currentQ = await queuePromise;
                hasInitialQueueSyncRef.current = true;
                updateQueueState(currentQ.slice(0, PLAYBACK_CONSTANTS.MAX_DISPLAYED_QUEUE_ITEMS));
                lastQueueSyncPlayTimeRef.current = lastPlayTime;
                lastSyncedSessionVersionRef.current = currentSessionVersion;
            }
            let latestDevices = devicesRef.current;
            if (devicesPromise) {
                const currentDevices = await devicesPromise;
                latestDevices = currentDevices;
                updateDevicesState(currentDevices);
            }

            if (
                backgroundAudioRef.current &&
                shouldSuppressBackgroundKeepAlive({
                    isMobile: isMobileBrowserEnvironment(),
                    devices: latestDevices,
                    preferredDeviceId: typeof djRef.current.getPreferredDeviceId === 'function'
                        ? djRef.current.getPreferredDeviceId()
                        : null,
                    activeDeviceType: !playbackState?.__optimisticFallback ? playbackState?.device?.type ?? null : null,
                })
            ) {
                stopBackgroundKeepAlive();
            }

            // Determine Device Name (suppress stale device revert while device transfer is converging,
            // never overwrite a real device name with synthetic startup fallback 'Connecting...',
            // and clear stale device name when all Connect devices vanish / freeze)
            if (!guard.suppressDeviceUpdate) {
                const nextDeviceName = resolveDisplayedDeviceName({
                    playbackState,
                    devices: latestDevices,
                    previousDeviceName: deviceNameRef.current,
                    hasFetchedDevices: lastDevicesFetchRef.current > 0,
                    preferredDeviceId: typeof djRef.current.getPreferredDeviceId === 'function'
                        ? djRef.current.getPreferredDeviceId()
                        : null,
                    isMobile: isMobileBrowserEnvironment(),
                });
                if (nextDeviceName !== deviceNameRef.current) {
                    updateDeviceName(nextDeviceName);
                }
            }

            // Sync Track Info (suppress stale track/play-state revert while transport command is converging)
            if (currentTrackItem) {
                if (!guard.suppressTrackUpdate) {
                    const finalTrack = djRef.current.enrichTrackWithCachedMetadata(currentTrackItem);
                    currentTrackRef.current = finalTrack;
                    setCurrentTrack(prev => {
                        if (isSameTrackDisplay(prev, finalTrack)) {
                            return prev;
                        }
                        if (shouldPersistSessionTrack) {
                            persistPlayingTrack(finalTrack, shouldUpdateSessionCache);
                        }
                        return finalTrack;
                    });
                }
                if (!guard.suppressPlayStateUpdate) {
                    updateIsPlaying(effectiveIsPlaying);
                }
            } else if (!guard.suppressTrackUpdate) {
                const isNonTrackMedia = Boolean(
                    playbackState &&
                    ((playbackState.item && playbackState.item.type !== 'track') ||
                        (playbackState.currently_playing_type &&
                            playbackState.currently_playing_type !== 'track' &&
                            playbackState.currently_playing_type !== 'unknown'))
                );
                if (isNonTrackMedia && (!isSessionActive || (!isForeignOrIdleInSession && playbackState?.is_playing))) {
                    currentTrackRef.current = null;
                    setCurrentTrack(null);
                    persistPlayingTrack(null, true);
                }
                if (!guard.suppressPlayStateUpdate) {
                    updateIsPlaying(false);
                }
            }

            // Update Status
            const djStatus = djRef.current.getDJStatus();
            setCurrentQuery(djStatus.currentQuery);
            setCurrentThought(djStatus.currentThought);

            return playbackState;
        } catch (syncErr) {
            console.error("Error in syncUIState:", syncErr);
            return null;
        }
    }, [stopBackgroundKeepAlive, updateQueueState, updateDevicesState, updateDeviceName, updateIsPlaying, persistPlayingTrack]);

    const attachDJInstance = useCallback((token: string) => {
        if (djRef.current) {
            djRef.current.updateAccessToken(token);
            applyStoredConfigToDJ(djRef.current);
            djRef.current.clearLastError({ resetWarningStatus: true });
            syncAIConfigSummary();
            return;
        }

        if (detachDJSubscriptionsRef.current) {
            detachDJSubscriptionsRef.current();
            detachDJSubscriptionsRef.current = null;
        }

        const dj = new DJCore(token);
        applyStoredConfigToDJ(dj);

        djRef.current = dj;
        setDjCore(dj);
        syncAIConfigSummary();
        const initialSnapshot = dj.getStateSnapshot();
        setScheduleState(initialSnapshot.schedule);
        setCurrentQuery(initialSnapshot.currentQuery);
        setCurrentThought(initialSnapshot.currentThought);
        setMobileWakeRequired(Boolean(initialSnapshot.mobileWakeRequired));
        if (initialSnapshot.status.startsWith('⏰')) {
            setStatus(initialSnapshot.status);
        }

        dj.setErrorCallback((errMsg: string, errInfo?: SpotifyApiErrorInfo) => {
            if (errInfo?.category === 'auth_expired') {
                handleAuthExpired();
            }
            const isCritical =
                errInfo?.category === 'auth_expired' ||
                errInfo?.category === 'forbidden' ||
                errInfo?.category === 'rate_limited';
            if (
                !isCritical &&
                ((typeof dj.isMobileWakeInProgress === 'function' && dj.isMobileWakeInProgress()) ||
                    (errInfo?.category === 'device_not_found' &&
                        typeof dj.canWakeLocalMobileSpotify === 'function' &&
                        dj.canWakeLocalMobileSpotify()))
            ) {
                return;
            }
            if (!errInfo) {
                pendingAIWarningRef.current = errMsg;
            } else {
                pendingAIWarningRef.current = null;
            }
            setError(prev => (prev === errMsg ? prev : errMsg));
        });
        const unsubscribeState = dj.subscribe((snapshot) => {
            if (!(typeof dj.isMobileWakeInProgress === 'function' && dj.isMobileWakeInProgress())) {
                setStatus(snapshot.status);
            }
            setCurrentQuery(snapshot.currentQuery);
            setCurrentThought(snapshot.currentThought);
            setMobileWakeRequired(Boolean(snapshot.mobileWakeRequired));
            setScheduleState(prev => (prev === snapshot.schedule ? prev : snapshot.schedule));
        });
        const unsubscribeLogs = dj.subscribeLogs((latestLogs) => {
            setDjLogs(prev =>
                prev.length === latestLogs.length && prev[0] === latestLogs[0]
                    ? prev
                    : latestLogs
            );
        });

        dj.setOnDevicesUpdatedCallback((freshDevices) => {
            lastDevicesFetchRef.current = Date.now();
            updateDevicesState(freshDevices);
            if (
                freshDevices.filter(d => Boolean(d && d.id && !d.is_restricted)).length === 0 &&
                !isPlayingRef.current &&
                deviceNameRef.current
            ) {
                updateDeviceName('');
            }
            if (
                backgroundAudioRef.current &&
                shouldSuppressBackgroundKeepAlive({
                    isMobile: isMobileBrowserEnvironment(),
                    devices: freshDevices,
                    preferredDeviceId: typeof dj.getPreferredDeviceId === 'function'
                        ? dj.getPreferredDeviceId()
                        : null,
                })
            ) {
                stopBackgroundKeepAlive();
            }
        });

        dj.setOnTracksPlayedCallback((tracks, meta) => {
            if (tracks.length > 0) {
                setError(prev => (prev && prev === pendingAIWarningRef.current ? prev : null));
                updateIsPlayPending(false);
                const first = tracks[0];
                currentTrackRef.current = first;
                setCurrentTrack(first);
                persistPlayingTrack(first, false);
                updateQueueState(tracks.slice(1, PLAYBACK_CONSTANTS.MAX_DISPLAYED_QUEUE_ITEMS + 1));
                lastTrackUriRef.current = first.uri;
                lastQueueSyncPlayTimeRef.current = dj.getLastPlayTime();
                lastSyncedSessionVersionRef.current = dj.getSessionCache().getSessionVersion();

                if (meta && meta.confirmedPlaying === false) {
                    convergenceRef.current.cancel();
                    updateIsPlaying(false);
                    setMobileWakeRequired(Boolean(meta.mobileWakeRequired));
                    return;
                }

                setMobileWakeRequired(false);
                updateIsPlaying(true);
                void convergenceRef.current.syncUntilConverged(
                    {
                        expectedTrackUri: first.uri,
                        expectedTrackKey: generateTrackKey(first),
                        expectedIsPlaying: true,
                    },
                    syncUIState
                );
            }
        });

        const savedSessionTracks = dj.getSessionCache().getSessionTracks();
        if (savedSessionTracks.length > 0) {
            const startIdx = dj.getSessionCache().getSessionStartIndex();
            updateQueueState(
                savedSessionTracks.slice(startIdx + 1, startIdx + 1 + PLAYBACK_CONSTANTS.MAX_DISPLAYED_QUEUE_ITEMS)
            );
        }

        detachDJSubscriptionsRef.current = () => {
            dj.setOnDevicesUpdatedCallback(undefined);
            unsubscribeState();
            unsubscribeLogs();
        };
    }, [handleAuthExpired, persistPlayingTrack, stopBackgroundKeepAlive, syncAIConfigSummary, syncUIState, updateDeviceName, updateDevicesState, updateIsPlayPending, updateIsPlaying, updateQueueState]);

    const reloadConfig = useCallback(() => {
        void runPlayerConfigReload({
            getDJ: () => djRef.current,
            stopBackgroundKeepAlive,
            setSetupStatus,
            setNeedsOnboarding,
            setAuthorized,
            setError,
            setStatus,
            clearPendingAIWarning: () => {
                pendingAIWarningRef.current = null;
            },
            attachDJInstance,
            resetLoggedOutState,
            onAIConfigChanged: syncAIConfigSummary,
        });
    }, [attachDJInstance, resetLoggedOutState, stopBackgroundKeepAlive, syncAIConfigSummary]);

    // Synchronize auth, settings, and schedule changes across browser tabs
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
            return;
        }
        const handleStorageChange = (e: StorageEvent) => {
            const action = classifyStorageEventAction(e.key);
            if (action === 'reload_config') {
                reloadConfig();
            } else if (action === 'sync_schedule') {
                const nextSchedule = getStoredJSON<ScheduleItem[]>(STORAGE_KEYS.DJ_SCHEDULE, []);
                setScheduleState(nextSchedule);
                if (djRef.current) {
                    djRef.current.setSchedule(nextSchedule, false);
                } else {
                    let effectiveQuery = getStorageItem(STORAGE_KEYS.DJ_LAST_QUERY, '') || null;
                    if (nextSchedule.length === 0) {
                        effectiveQuery = null;
                        setCurrentQuery(null);
                    } else if (isWaitingForScheduleStart(nextSchedule)) {
                        if (effectiveQuery && nextSchedule.some(item => getScheduleItemSignature(item) === effectiveQuery)) {
                            effectiveQuery = null;
                        }
                        setCurrentQuery(prev =>
                            prev && nextSchedule.some(item => getScheduleItemSignature(item) === prev) ? null : prev
                        );
                    }
                    setCurrentThought(resolveScheduleThought(nextSchedule, effectiveQuery));
                }
            } else if (action === 'sync_query') {
                setCurrentQuery(getStorageItem(STORAGE_KEYS.DJ_LAST_QUERY, '') || null);
            }
        };
        window.addEventListener('storage', handleStorageChange);
        return () => {
            window.removeEventListener('storage', handleStorageChange);
        };
    }, [reloadConfig]);

    // Initialize Auth & DJCore
    useEffect(() => {
        let isCancelled = false;
        const convergenceController = convergenceRef.current;

        const init = async () => {
            try {
                const initialSetup = computeSetupStatus();
                setSetupStatus(initialSetup);

                const params = new URLSearchParams(window.location.search);
                const code = params.get('code');
                const returnedState = params.get('state');
                const oauthError = params.get('error');
                const storedClientId = getStorageItem(STORAGE_KEYS.SPOTIFY_CLIENT_ID, '').trim();

                if (oauthError) {
                    window.history.replaceState({}, document.title, window.location.pathname);
                    removeStorageItem(STORAGE_KEYS.SPOTIFY_VERIFIER);
                    removeStorageItem(STORAGE_KEYS.SPOTIFY_AUTH_STATE);
                    const oauthMsg = oauthError === 'access_denied'
                        ? 'Spotify authorization was cancelled. Please click Login to connect your account. (Spotifyの認証がキャンセルされました)'
                        : `Spotify authorization failed: ${oauthError} (Spotify認証エラー: ${oauthError})`;
                    setError(oauthMsg);
                }

                const hasPendingAuth = Boolean(
                    storedClientId &&
                    !oauthError &&
                    (code || SpotifyAuth.isAuthenticated() || getStorageItem(STORAGE_KEYS.SPOTIFY_REFRESH_TOKEN, '').trim())
                );
                setNeedsOnboarding(shouldShowOnboarding({
                    setupStatus: initialSetup,
                    authorized: SpotifyAuth.isAuthenticated(),
                    isAuthPending: hasPendingAuth,
                }));

                if (!storedClientId) {
                    setStatus('Please configure settings first.');
                    return;
                }

                let token: string | null = SpotifyAuth.getAccessToken();

                if (code) {
                    setStatus('Authenticating...');
                    token = await SpotifyAuth.handleCallback(storedClientId, code, returnedState);
                    window.history.replaceState({}, document.title, window.location.pathname);
                    if (!token) {
                        const callbackErr = SpotifyAuth.getLastError();
                        if (callbackErr) {
                            setError(callbackErr);
                        }
                    }
                }

                if (isCancelled) return;

                if (!token || !SpotifyAuth.isAuthenticated()) {
                    const newToken = await SpotifyAuth.refreshToken(storedClientId);
                    if (isCancelled) return;
                    if (newToken) {
                        token = newToken;
                        console.log("Token refreshed successfully");
                    } else {
                        SpotifyAuth.logout();
                        const latestSetup = computeSetupStatus();
                        setSetupStatus(latestSetup);
                        setAuthorized(false);
                        setNeedsOnboarding(shouldShowOnboarding({
                            setupStatus: latestSetup,
                            authorized: false,
                            isAuthPending: false,
                        }));
                        setStatus('connect_needed');
                        return;
                    }
                }

                if (isCancelled) return;

                const finalSetup = computeSetupStatus();
                setSetupStatus(finalSetup);
                setAuthorized(true);
                setNeedsOnboarding(shouldShowOnboarding({
                    setupStatus: finalSetup,
                    authorized: true,
                    isAuthPending: false,
                }));
                setStatus('Ready');

                attachDJInstance(token);
            } catch (initError: unknown) {
                if (isCancelled) return;
                console.error("Fatal initialization error:", initError);
                const msg = initError instanceof Error ? initError.message : String(initError);
                setStatus(`Init Error: ${msg}`);
                setError(msg);
            }
        };

        init();

        return () => {
            isCancelled = true;
            cancelPendingMobileWake();
            stopBackgroundKeepAlive();
            convergenceController.cancel();
            if (detachDJSubscriptionsRef.current) {
                detachDJSubscriptionsRef.current();
                detachDJSubscriptionsRef.current = null;
            }
        };
    }, [attachDJInstance, cancelPendingMobileWake, stopBackgroundKeepAlive]);

    const handleLoopError = useCallback((msg: string) => {
        setError(prev => (prev === msg ? prev : msg));
    }, []);

    // Manage decoupled UI polling & DJ background loops
    useDJPollingLoops({
        authorized,
        djCore,
        syncUIState,
        onError: handleLoopError,
        onAuthExpired: handleAuthExpired,
    });

    // Memoized Handlers
    const startBackgroundKeepAlive = useCallback(() => {
        if (getStorageItem(STORAGE_KEYS.BACKGROUND_KEEP_ALIVE) !== 'true') return;
        if (
            shouldSuppressBackgroundKeepAlive({
                isMobile: isMobileBrowserEnvironment(),
                devices: devicesRef.current,
                preferredDeviceId: typeof djRef.current?.getPreferredDeviceId === 'function'
                    ? djRef.current.getPreferredDeviceId()
                    : null,
            })
        ) {
            stopBackgroundKeepAlive();
            return;
        }

        if (!backgroundAudioRef.current) {
            const SILENT_MP3 = 'data:audio/mp3;base64,SUQzBAAAAAABEVRYWFgAAAAAtAAADgAAAB5WFb4AAABAAAAAAAAAAAAAA//uQZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAASW5mbwAAAA8AAAAEAAABIADAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMAAA//uQZAAAAAAA0gAAAAABBQAA0gAAAAEAABAAAAAAAABAAAAAAAAAAAAAAP/7kGQAAAAAADSAAAAAAAEAAADSAAAAAQAAEAAAAAAAQAAAAAAAAAAAAAA//uQZAAAAAAA0gAAAAAAAQAAANIAAAABAAAQAAAAAAAQAAAAAAAAAAAAAAD/+5BkAAAAAADSAAAAAAABAAAA0gAAAAEAABAAAAAAAEAAAAAAAAAAAAAAA//uQZAAAAAAA0gAAAAAAAQAAANIAAAABAAAQAAAAAAAQAAAAAAAAAAAAAAA==';
            const audio = new Audio(SILENT_MP3);
            audio.loop = true;
            audio.volume = 0.01;
            backgroundAudioRef.current = audio;
        }

        backgroundAudioRef.current.play().catch(e => {
            console.warn("Background audio auto-play blocked. User interaction required.", e);
        });
        console.log("🔊 Background Keep-Alive Audio Started");
    }, [stopBackgroundKeepAlive]);

    const handleWakeSpotify = useCallback(async () => {
        const dj = djRef.current;
        if (!dj) {
            setError(PLAYER_NOT_READY_MESSAGE);
            return;
        }
        const now = Date.now();
        if (
            typeof dj.isMobileWakeInProgress === 'function' &&
            dj.isMobileWakeInProgress() &&
            now - lastWakeTapTimeRef.current < 800
        ) {
            return;
        }
        lastWakeTapTimeRef.current = now;
        const seqId = ++wakeSeqIdRef.current;
        pendingMobileWakeTimestampRef.current = now;
        dj.setMobileWakeInProgress(true);
        updateIsPlayPending(true);
        setError(null);
        setStatus('📱 Waking Spotify... (Spotifyアプリを起動しています...)');

        let stoppedTerminally = false;
        let terminalError: SpotifyApiErrorInfo | undefined;
        const result = await runMobileSpotifyWakeSequence({
            dj,
            shouldAbort: () => seqId !== wakeSeqIdRef.current || djRef.current !== dj,
            onDevicesPolled: (freshDevices) => {
                lastDevicesFetchRef.current = Date.now();
                updateDevicesState(freshDevices);
            },
            onTerminalStop: (errInfo) => {
                stoppedTerminally = true;
                terminalError = errInfo;
            },
        });

        if (seqId !== wakeSeqIdRef.current || djRef.current !== dj) {
            return;
        }

        dj.setMobileWakeInProgress(false);
        updateIsPlayPending(false);

        if (result.started) {
            pendingMobileWakeTimestampRef.current = 0;
            dj.clearMobileWakeRequired();
            setMobileWakeRequired(false);
            updateIsPlaying(true);
            setStatus('Ready');
            void convergenceRef.current.syncUntilConverged(
                { expectedIsPlaying: true },
                syncUIState
            );
        } else {
            const currentVisibility =
                typeof document !== 'undefined' ? document.visibilityState : 'visible';
            const wakeStillNeeded = !stoppedTerminally && dj.isMobileWakeRequired();
            if (!shouldRetainPendingMobileWake(false, currentVisibility, wakeStillNeeded)) {
                pendingMobileWakeTimestampRef.current = 0;
            }
            setMobileWakeRequired(dj.isMobileWakeRequired());
            updateIsPlaying(false);
            const snap = dj.getStateSnapshot();
            setStatus(snap.status);
            if (terminalError?.message) {
                const msg = terminalError.message;
                setError(prev => (prev === msg ? prev : msg));
            } else if (!wakeStillNeeded && snap.lastError) {
                const msg = snap.lastError;
                setError(prev => (prev === msg ? prev : msg));
            }
            if (currentVisibility !== 'hidden') {
                void syncUIState({ forceAll: true });
            }
        }
    }, [syncUIState, updateDevicesState, updateIsPlayPending, updateIsPlaying]);

    // If the mobile browser (e.g. iOS Safari or Android 16/17 Cached App Freezer / background fetch throttle)
    // suspended timers or failed background fetches while the user switched to Spotify via `handleWakeSpotify`,
    // finish starting external/session playback cleanly when the user returns within 45s without re-launching `spotify:`.
    useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
            return;
        }
        const handleVisibilityWakeReturn = () => {
            if (document.visibilityState && document.visibilityState !== 'visible') return;
            const wakeStartedAt = pendingMobileWakeTimestampRef.current;
            if (wakeStartedAt <= 0) return;

            const dj = djRef.current;
            if (Date.now() - wakeStartedAt > 45_000) {
                cancelPendingMobileWake();
                if (dj) {
                    setStatus(dj.getStateSnapshot().status);
                }
                return;
            }
            if (!dj || isPlayingRef.current || !dj.isMobileWakeRequired()) {
                cancelPendingMobileWake();
                return;
            }
            // If `handleWakeSpotify` is already mid-flight inside `dj.resume({ fromMobileWake: true })`,
            // let that active promise finish instead of racing a duplicate foreground wake sequence.
            if (typeof dj.isResumeInFlight === 'function' && dj.isResumeInFlight()) {
                return;
            }

            const returnSeqId = ++wakeSeqIdRef.current;
            pendingMobileWakeTimestampRef.current = 0;
            dj.setMobileWakeInProgress(true);
            updateIsPlayPending(true);
            setStatus('📱 Connecting to Spotify... (Spotifyに接続して再生を開始しています...)');

            void runMobileSpotifyWakeSequence({
                dj,
                launchUri: () => false,
                pollDelaysMs: [0, 800, 1400],
                shouldAbort: () => returnSeqId !== wakeSeqIdRef.current || djRef.current !== dj,
                onDevicesPolled: (freshDevices) => {
                    lastDevicesFetchRef.current = Date.now();
                    updateDevicesState(freshDevices);
                },
            }).then((result) => {
                if (returnSeqId !== wakeSeqIdRef.current || djRef.current !== dj) {
                    return;
                }
                dj.setMobileWakeInProgress(false);
                updateIsPlayPending(false);
                if (result.started) {
                    dj.clearMobileWakeRequired();
                    setMobileWakeRequired(false);
                    updateIsPlaying(true);
                    setStatus('Ready');
                    void convergenceRef.current.syncUntilConverged(
                        { expectedIsPlaying: true },
                        syncUIState
                    );
                } else {
                    setMobileWakeRequired(dj.isMobileWakeRequired());
                    updateIsPlaying(false);
                    setStatus(dj.getStateSnapshot().status);
                    void syncUIState({ forceAll: true });
                }
            });
        };
        document.addEventListener('visibilitychange', handleVisibilityWakeReturn);
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('focus', handleVisibilityWakeReturn);
        }
        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityWakeReturn);
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                window.removeEventListener('focus', handleVisibilityWakeReturn);
            }
        };
    }, [cancelPendingMobileWake, syncUIState, updateDevicesState, updateIsPlayPending, updateIsPlaying]);

    const hasKnownEmptyDevicesOnMobile = useCallback((dj: DJCore): boolean => {
        return Boolean(
            lastDevicesFetchRef.current > 0 &&
            devicesRef.current.filter(d => Boolean(d && d.id && !d.is_restricted)).length === 0 &&
            typeof dj.canWakeLocalMobileSpotify === 'function' &&
            dj.canWakeLocalMobileSpotify(devicesRef.current)
        );
    }, []);

    const handleNext = useCallback(async () => {
        startBackgroundKeepAlive();
        const dj = djRef.current;
        if (!dj) {
            setError(PLAYER_NOT_READY_MESSAGE);
            return;
        }
        {
            if (
                (typeof dj.isMobileWakeRequired === 'function' && dj.isMobileWakeRequired()) ||
                hasKnownEmptyDevicesOnMobile(dj)
            ) {
                if (typeof dj.stageNavigationForMobileWake === 'function') {
                    dj.stageNavigationForMobileWake({ type: 'next' });
                }
                await handleWakeSpotify();
                return;
            }
            const navSeq = ++playToggleSeqRef.current;
            const previousTrack = currentTrackRef.current;
            const previousUri = lastTrackUriRef.current;
            const currentQueue = queueRef.current;
            let expectedNextUri: string | null = null;
            let expectedNextKey: string | null = null;
            if (currentQueue.length > 0) {
                const nextTrack = currentQueue[0];
                const remaining = currentQueue.slice(1);
                expectedNextUri = nextTrack.uri || null;
                expectedNextKey = generateTrackKey(nextTrack);
                currentTrackRef.current = nextTrack;
                setCurrentTrack(nextTrack);
                persistPlayingTrack(nextTrack, false);
                lastTrackUriRef.current = expectedNextUri;
                updateQueueState(remaining);
            }
            const playTimeBefore = dj.getLastPlayTime();
            const res = await dj.next();
            if (navSeq !== playToggleSeqRef.current || djRef.current !== dj) {
                return;
            }
            if (res.ok) {
                setMobileWakeRequired(false);
                if (dj.getLastPlayTime() === playTimeBefore) {
                    void convergenceRef.current.syncUntilConverged(
                        expectedNextUri
                            ? {
                                expectedTrackUri: expectedNextUri,
                                expectedTrackKey: expectedNextKey,
                                departedTrackUri: previousUri,
                            }
                            : { departedTrackUri: previousUri },
                        syncUIState
                    );
                }
            } else {
                const isSessionStagedForWake = Boolean(
                    res.mobileWakeRequired &&
                    typeof dj.isSessionPlaybackActive === 'function' &&
                    dj.isSessionPlaybackActive()
                );
                if (currentQueue.length > 0 && !isSessionStagedForWake) {
                    // Revert optimistic track & queue shift if skip failed outside staged mobile session wake
                    currentTrackRef.current = previousTrack;
                    setCurrentTrack(previousTrack);
                    persistPlayingTrack(previousTrack, false);
                    lastTrackUriRef.current = previousUri;
                    updateQueueState(currentQueue);
                }
                if (res.mobileWakeRequired) {
                    if (hasActiveBrowserUserGesture()) {
                        await handleWakeSpotify();
                        return;
                    }
                    setMobileWakeRequired(true);
                    setError(null);
                    setStatus(dj.getStateSnapshot().status);
                } else if (res.error?.message) {
                    const errMsg = res.error.message;
                    setError(prev => (prev === errMsg ? prev : errMsg));
                }
            }
        }
    }, [handleWakeSpotify, hasKnownEmptyDevicesOnMobile, startBackgroundKeepAlive, syncUIState, updateQueueState, persistPlayingTrack]);

    const handlePrev = useCallback(async () => {
        startBackgroundKeepAlive();
        const dj = djRef.current;
        if (!dj) {
            setError(PLAYER_NOT_READY_MESSAGE);
            return;
        }
        {
            if (
                (typeof dj.isMobileWakeRequired === 'function' && dj.isMobileWakeRequired()) ||
                hasKnownEmptyDevicesOnMobile(dj)
            ) {
                if (typeof dj.stageNavigationForMobileWake === 'function') {
                    dj.stageNavigationForMobileWake({ type: 'previous' });
                }
                await handleWakeSpotify();
                return;
            }
            const navSeq = ++playToggleSeqRef.current;
            const previousUri = lastTrackUriRef.current;
            const previousProgressMs = lastProgressMsRef.current;
            const playTimeBefore = dj.getLastPlayTime();
            const res = await dj.previous();
            if (navSeq !== playToggleSeqRef.current || djRef.current !== dj) {
                return;
            }
            if (res.ok) {
                setMobileWakeRequired(false);
                if (dj.getLastPlayTime() === playTimeBefore) {
                    void convergenceRef.current.syncUntilConverged(
                        {
                            departedTrackUri: previousUri,
                            departedProgressMs: previousProgressMs,
                            allowSameTrackRewind: true,
                        },
                        syncUIState
                    );
                }
            } else if (res.mobileWakeRequired) {
                if (hasActiveBrowserUserGesture()) {
                    await handleWakeSpotify();
                    return;
                }
                setMobileWakeRequired(true);
                setError(null);
                setStatus(dj.getStateSnapshot().status);
            } else if (res.error?.message) {
                const errMsg = res.error.message;
                setError(prev => (prev === errMsg ? prev : errMsg));
            }
        }
    }, [handleWakeSpotify, hasKnownEmptyDevicesOnMobile, startBackgroundKeepAlive, syncUIState]);

    const handleTogglePlay = useCallback(async () => {
        startBackgroundKeepAlive();
        const dj = djRef.current;
        if (!dj) {
            setError(PLAYER_NOT_READY_MESSAGE);
            return;
        }

        const targetIsPlaying = !isPlayingRef.current;
        if (!targetIsPlaying) {
            cancelPendingMobileWake();
        } else {
            if (isPlayPendingRef.current) {
                // Ignore impatient duplicate Play tap while `dj.resume()` or `handleWakeSpotify()` is
                // already in flight so `transportCommandSeq` does not self-abort mid-verification.
                return;
            }
            if (
                (typeof dj.isMobileWakeRequired === 'function' && dj.isMobileWakeRequired()) ||
                hasKnownEmptyDevicesOnMobile(dj)
            ) {
                await handleWakeSpotify();
                return;
            }
        }

        const toggleSeq = ++playToggleSeqRef.current;
        const deferOptimisticPlayOnMobile = Boolean(
            targetIsPlaying &&
            typeof dj.canWakeLocalMobileSpotify === 'function' &&
            dj.canWakeLocalMobileSpotify()
        );
        const playTimeBefore = dj.getLastPlayTime();
        if (!deferOptimisticPlayOnMobile) {
            updateIsPlaying(targetIsPlaying);
        } else {
            updateIsPlayPending(true);
            setStatus('▶️ Starting playback... (再生を開始しています...)');
        }

        let res: SpotifyControlResult;
        try {
            res = targetIsPlaying
                ? await dj.resume()
                : await dj.pause();
        } finally {
            if (toggleSeq === playToggleSeqRef.current && djRef.current === dj && deferOptimisticPlayOnMobile) {
                updateIsPlayPending(false);
            }
        }
        if (toggleSeq !== playToggleSeqRef.current || djRef.current !== dj) {
            return;
        }
        if (res.ok) {
            updateIsPlaying(targetIsPlaying);
            if (targetIsPlaying) {
                setMobileWakeRequired(false);
                if (deferOptimisticPlayOnMobile) {
                    const snapStatus = dj.getStateSnapshot().status;
                    setStatus(snapStatus.startsWith('📱') ? 'Ready' : snapStatus);
                }
            }
            // If resume() initiated playTracks(), setOnTracksPlayedCallback has already
            // registered a full expectedTrackUri + expectedIsPlaying convergence guard.
            // On pause (!targetIsPlaying), always register expectedIsPlaying: false even if
            // dj.pause() reset lastPlayTime to 0 on an unconfirmed session.
            if (!targetIsPlaying || dj.getLastPlayTime() === playTimeBefore) {
                void convergenceRef.current.syncUntilConverged(
                    { expectedIsPlaying: targetIsPlaying },
                    syncUIState
                );
            }
        } else {
            convergenceRef.current.cancel();
            updateIsPlaying(!targetIsPlaying);
            if (targetIsPlaying && res.mobileWakeRequired) {
                if (hasActiveBrowserUserGesture()) {
                    await handleWakeSpotify();
                    return;
                }
                setMobileWakeRequired(true);
                setError(null);
                setStatus(dj.getStateSnapshot().status);
            } else {
                if (res.error?.message) {
                    const errMsg = res.error.message;
                    setError(prev => (prev === errMsg ? prev : errMsg));
                }
                if (deferOptimisticPlayOnMobile) {
                    setStatus(dj.getStateSnapshot().status);
                }
            }
        }
    }, [cancelPendingMobileWake, handleWakeSpotify, hasKnownEmptyDevicesOnMobile, startBackgroundKeepAlive, syncUIState, updateIsPlayPending, updateIsPlaying]);

    const handlePlayQueueIndex = useCallback(async (index: number) => {
        startBackgroundKeepAlive();
        const dj = djRef.current;
        if (!dj) return;
        const currentQueue = queueRef.current;
        if (index < 0 || index >= currentQueue.length) return;
        if (
            (typeof dj.isMobileWakeRequired === 'function' && dj.isMobileWakeRequired()) ||
            hasKnownEmptyDevicesOnMobile(dj)
        ) {
            if (typeof dj.stageNavigationForMobileWake === 'function') {
                dj.stageNavigationForMobileWake({
                    type: 'queue',
                    index,
                    displayedQueue: currentQueue,
                });
            }
            await handleWakeSpotify();
            return;
        }
        const jumpSeq = ++playToggleSeqRef.current;
        try {
            await dj.playFromQueueIndex(index, currentQueue);
            if (jumpSeq !== playToggleSeqRef.current || djRef.current !== dj) {
                return;
            }
            if (typeof dj.isMobileWakeRequired === 'function' && dj.isMobileWakeRequired()) {
                if (hasActiveBrowserUserGesture()) {
                    await handleWakeSpotify();
                    return;
                }
                setMobileWakeRequired(true);
                setError(null);
                setStatus(dj.getStateSnapshot().status);
            }
        } catch (err) {
            if (jumpSeq !== playToggleSeqRef.current || djRef.current !== dj) {
                return;
            }
            if (typeof dj.isMobileWakeRequired === 'function' && dj.isMobileWakeRequired()) {
                if (hasActiveBrowserUserGesture()) {
                    await handleWakeSpotify();
                    return;
                }
                setMobileWakeRequired(true);
                setError(null);
                setStatus(dj.getStateSnapshot().status);
                return;
            }
            const msg = err instanceof Error ? err.message : String(err);
            setError(prev => (prev === msg ? prev : msg));
        }
    }, [handleWakeSpotify, hasKnownEmptyDevicesOnMobile, startBackgroundKeepAlive]);

    const handleRemoveScheduleItem = useCallback((index: number) => {
        if (djRef.current) {
            const prevQuery = djRef.current.getDJStatus().currentQuery;
            const prevStatus = djRef.current.getStateSnapshot().status;
            const newSchedule = djRef.current.removeScheduleItem(index, true);
            setScheduleState([...newSchedule]);
            if (newSchedule.length === 0) {
                setCurrentQuery(null);
                setCurrentThought(null);
            } else {
                const nextDjStatus = djRef.current.getDJStatus();
                setCurrentQuery(nextDjStatus.currentQuery);
                setCurrentThought(nextDjStatus.currentThought);
                if (prevQuery !== null || prevStatus.startsWith('⏰')) {
                    void djRef.current.processDJLoop(true, false).catch((err) => {
                        console.warn('Schedule transition after item removal failed:', err);
                    });
                }
            }
        } else {
            setScheduleState(prev => {
                if (index < 0 || index >= prev.length) return prev;
                const next = prev.filter((_, i) => i !== index);
                setStoredJSON(STORAGE_KEYS.DJ_SCHEDULE, next);
                if (next.length === 0) {
                    setCurrentQuery(null);
                    setCurrentThought(null);
                    removeStorageItem(STORAGE_KEYS.DJ_LAST_QUERY);
                } else {
                    let savedQ = getStorageItem(STORAGE_KEYS.DJ_LAST_QUERY, '') || null;
                    if (isWaitingForScheduleStart(next)) {
                        if (savedQ && next.some(item => getScheduleItemSignature(item) === savedQ)) {
                            savedQ = null;
                            setCurrentQuery(null);
                            removeStorageItem(STORAGE_KEYS.DJ_LAST_QUERY);
                        }
                    }
                    setCurrentThought(resolveScheduleThought(next, savedQ));
                }
                return next;
            });
        }
    }, []);

    const refreshDevices = useCallback(async () => {
        if (djRef.current) {
            const d = await djRef.current.getDevices();
            updateDevicesState(d);
        }
    }, [updateDevicesState]);

    const setDevice = useCallback(async (deviceId: string) => {
        if (!djRef.current) {
            setError(PLAYER_NOT_READY_MESSAGE);
            return;
        }
        {
            const prevDeviceName = deviceNameRef.current;
            const targetDevice = devicesRef.current.find(d => d.id === deviceId);
            if (targetDevice?.name) {
                updateDeviceName(targetDevice.name);
            }
            if (
                backgroundAudioRef.current &&
                shouldSuppressBackgroundKeepAlive({
                    isMobile: isMobileBrowserEnvironment(),
                    devices: devicesRef.current,
                    preferredDeviceId: deviceId,
                    activeDeviceType: targetDevice?.type ?? null,
                })
            ) {
                stopBackgroundKeepAlive();
            }
            const shouldStartSessionOnNewDevice =
                (typeof djRef.current.hasPendingStartRetry === 'function' && djRef.current.hasPendingStartRetry()) ||
                (
                    typeof djRef.current.hasConfirmedPlayback === 'function' &&
                    !djRef.current.hasConfirmedPlayback() &&
                    typeof djRef.current.isSessionPlaybackActive === 'function' &&
                    djRef.current.isSessionPlaybackActive()
                );

            if (shouldStartSessionOnNewDevice) {
                // Pin preferred device without sending `play: true` (which would briefly blast leftover
                // external audio and risk triggering external-context wipe) or `play: false` (which stops
                // Android `ForegroundKeeperService`), then start the staged ContextDJ session directly.
                const pinRes = await djRef.current.setActiveDevice(deviceId, { deferTransfer: true });
                if (!pinRes.ok) {
                    updateDeviceName(prevDeviceName);
                    if (pinRes.error?.message) {
                        const msg = pinRes.error.message;
                        setError(prev => (prev === msg ? prev : msg));
                    }
                    return;
                }
                const startRes = await djRef.current.resume();
                if (startRes.ok) {
                    setMobileWakeRequired(false);
                    void convergenceRef.current.syncUntilConverged(
                        { expectedDeviceId: deviceId, expectedIsPlaying: true },
                        syncUIState
                    );
                } else if (startRes.mobileWakeRequired) {
                    setMobileWakeRequired(true);
                    setError(null);
                    setStatus(djRef.current.getStateSnapshot().status);
                } else if (startRes.error?.message) {
                    const msg = startRes.error.message;
                    setError(prev => (prev === msg ? prev : msg));
                }
                return;
            }

            const deferIdleMobileTransfer = Boolean(
                !isPlayingRef.current && isMobileSpotifyDevice(targetDevice)
            );
            const res = await djRef.current.setActiveDevice(
                deviceId,
                isPlayingRef.current
                    ? { play: true }
                    : deferIdleMobileTransfer
                        ? { deferTransfer: true }
                        : undefined
            );
            if (res.ok) {
                if (!deferIdleMobileTransfer) {
                    void convergenceRef.current.syncUntilConverged(
                        { expectedDeviceId: deviceId },
                        syncUIState
                    );
                }
            } else {
                updateDeviceName(prevDeviceName);
                if (res.error?.message) {
                    const msg = res.error.message;
                    setError(prev => (prev === msg ? prev : msg));
                }
            }
        }
    }, [stopBackgroundKeepAlive, syncUIState, updateDeviceName]);

    const clearError = useCallback(() => {
        pendingAIWarningRef.current = null;
        djRef.current?.clearLastError();
        setError(null);
    }, []);

    // Granular Context Values to isolate re-renders
    const logsContextValue = useMemo<PlayerLogsContextType>(() => ({
        logs: djLogs,
    }), [djLogs]);

    const exposedSchedule = isHydrated ? schedule : EMPTY_SCHEDULE;
    const exposedTrack = isHydrated ? currentTrack : null;
    const exposedQuery = isHydrated ? currentQuery : null;
    const exposedThought = isHydrated ? currentThought : null;

    const queueScheduleContextValue = useMemo<PlayerQueueScheduleContextType>(() => ({
        queue,
        schedule: exposedSchedule,
        setSchedule,
        handleRemoveScheduleItem,
    }), [queue, exposedSchedule, setSchedule, handleRemoveScheduleItem]);

    const playbackContextValue = useMemo<PlayerPlaybackContextType>(() => ({
        status,
        currentTrack: exposedTrack,
        isPlaying,
        isPlayPending,
        deviceName,
        devices,
        currentQuery: exposedQuery,
        currentThought: exposedThought,
        error,
        mobileWakeRequired,
    }), [
        status,
        exposedTrack,
        isPlaying,
        isPlayPending,
        deviceName,
        devices,
        exposedQuery,
        exposedThought,
        error,
        mobileWakeRequired,
    ]);

    const actionsContextValue = useMemo<PlayerActionsContextType>(() => ({
        djCore,
        authorized,
        needsOnboarding,
        setupStatus,
        aiConfigSummary,
        setStatus,
        setSchedule,
        refreshDevices,
        setDevice,
        handleNext,
        handlePrev,
        handleTogglePlay,
        handleWakeSpotify,
        handlePlayQueueIndex,
        handleRemoveScheduleItem,
        clearError,
        startBackgroundKeepAlive,
        syncUIState,
        reloadConfig,
    }), [
        djCore,
        authorized,
        needsOnboarding,
        setupStatus,
        aiConfigSummary,
        setSchedule,
        refreshDevices,
        setDevice,
        handleNext,
        handlePrev,
        handleTogglePlay,
        handleWakeSpotify,
        handlePlayQueueIndex,
        handleRemoveScheduleItem,
        clearError,
        startBackgroundKeepAlive,
        syncUIState,
        reloadConfig,
    ]);

    return (
        <PlayerActionsContext.Provider value={actionsContextValue}>
            <PlayerPlaybackContext.Provider value={playbackContextValue}>
                <PlayerQueueScheduleContext.Provider value={queueScheduleContextValue}>
                    <PlayerLogsContext.Provider value={logsContextValue}>
                        {children}
                    </PlayerLogsContext.Provider>
                </PlayerQueueScheduleContext.Provider>
            </PlayerPlaybackContext.Provider>
        </PlayerActionsContext.Provider>
    );
}

export function usePlayerLogs(): PlayerLogsContextType {
    const context = useContext(PlayerLogsContext);
    if (context === undefined) {
        throw new Error('usePlayerLogs must be used within a PlayerProvider');
    }
    return context;
}

export function usePlayerQueueSchedule(): PlayerQueueScheduleContextType {
    const context = useContext(PlayerQueueScheduleContext);
    if (context === undefined) {
        throw new Error('usePlayerQueueSchedule must be used within a PlayerProvider');
    }
    return context;
}

export function usePlayerPlayback(): PlayerPlaybackContextType {
    const context = useContext(PlayerPlaybackContext);
    if (context === undefined) {
        throw new Error('usePlayerPlayback must be used within a PlayerProvider');
    }
    return context;
}

export function usePlayerActions(): PlayerActionsContextType {
    const context = useContext(PlayerActionsContext);
    if (context === undefined) {
        throw new Error('usePlayerActions must be used within a PlayerProvider');
    }
    return context;
}

/**
 * Combined hook preserved for backward compatibility.
 * Prefer `usePlayerPlayback`, `usePlayerQueueSchedule`, `usePlayerActions`, or `usePlayerLogs`
 * in performance-sensitive components to avoid unnecessary re-renders.
 */
export function usePlayer(): PlayerContextType {
    const actions = usePlayerActions();
    const playback = usePlayerPlayback();
    const queueSchedule = usePlayerQueueSchedule();
    const logs = usePlayerLogs();

    return useMemo<PlayerContextType>(() => ({
        ...actions,
        ...playback,
        ...queueSchedule,
        ...logs,
    }), [actions, playback, queueSchedule, logs]);
}
