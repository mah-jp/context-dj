import { AIProvider } from './types';
import { GEMINI_DEFAULT_MODEL } from './ai-models';

export const STORAGE_KEYS = {
    // Spotify Auth
    SPOTIFY_CLIENT_ID: 'spotify_client_id',
    SPOTIFY_ACCESS_TOKEN: 'spotify_access_token',
    SPOTIFY_REFRESH_TOKEN: 'spotify_refresh_token',
    SPOTIFY_EXPIRES_AT: 'spotify_expires_at',
    SPOTIFY_VERIFIER: 'spotify_verifier',
    SPOTIFY_AUTH_STATE: 'spotify_auth_state',

    // AI Settings
    SELECTED_AI_PROVIDER: 'selected_ai_provider',
    OPENAI_API_KEY: 'openai_api_key',
    OPENAI_MODEL: 'openai_model',
    GEMINI_API_KEY: 'gemini_api_key',
    GEMINI_MODEL: 'gemini_model',

    // App State
    DJ_SCHEDULE: 'dj_schedule',
    DJ_LAST_QUERY: 'dj_last_query',
    PROMPT_HISTORY: 'prompt_history',
    PERSONAL_PREFERENCE: 'personal_preference',
    PERSONAL_PREFERENCE_HISTORY: 'personal_pref_history',
    VOICE_INPUT_LANG: 'voice_input_lang',
    BACKGROUND_KEEP_ALIVE: 'background_keep_alive',
    SHOW_AI_THOUGHT: 'show_ai_thought',
    AI_FILTERING_ENABLED: 'ai_filtering_enabled',
    TRACK_METADATA_CACHE: 'dj_track_metadata_cache',
    DJ_CURRENT_SESSION_TRACKS: 'dj_current_session_tracks',
    DJ_CURRENT_PLAYING_TRACK: 'dj_current_playing_track',
    SHOW_NOTES: 'dj_show_notes',
} as const;

export const DEFAULT_MODELS = {
    OPENAI: 'gpt-5.4-mini',
    GEMINI: GEMINI_DEFAULT_MODEL,
} as const;

export const DEFAULTS = {
    AI_PROVIDER: 'openai' as AIProvider,
    VOICE_LANG: 'ja-JP' as string,
    BACKGROUND_KEEP_ALIVE: false as boolean,
    AI_FILTERING_ENABLED: true as boolean,
} as const;

export const PRIVACY_NOTICE = {
    EN: "All Secure Information (API Keys, etc.) is stored **locally in your browser**. We do NOT send this information to any external server other than the respective AI providers (OpenAI/Google) for the sole purpose of generating responses.",
    JP: "安全に関わる情報 (APIキーなど) は、すべて**ご利用のブラウザ内にローカル保存**されます。応答生成の目的以外で、各AIプロバイダー (OpenAI/Google) 以外の外部サーバーに情報を送信することは一切ありません。"
};

export const SPOTIFY_AUTH_CONSTANTS = {
    AUTH_URL: 'https://accounts.spotify.com/authorize',
    TOKEN_URL: 'https://accounts.spotify.com/api/token',
    SCOPES: [
        'user-read-playback-state',
        'user-modify-playback-state',
        'user-read-currently-playing',
        'streaming',
        'app-remote-control',
        'playlist-read-private',
        'user-read-email',
        'user-read-private',
        'user-library-read',
        'user-library-modify',
    ],
} as const;

export const PLAYBACK_CONSTANTS = {
    UI_POLL_INTERVAL_MS: 3000,
    UI_POLL_FAST_INTERVAL_MS: 1000,
    DJ_LOOP_INTERVAL_MS: 5000,
    DJ_LOOP_BACKGROUND_INTERVAL_MS: 30000, // 30s when app is hidden/backgrounded to prevent overheating & save battery
    DEVICE_REFRESH_INTERVAL_MS: 30000, // 30s interval for background device discovery unless forced
    TOKEN_REFRESH_BUFFER_MS: 300000, // 5 minutes
    TRACK_REMAINING_THRESHOLD_MS: 10000,
    MIN_QUEUE_SIZE_FOR_REFILL: 3,
    TRACK_SEARCH_LIMIT: 10, // Spotify 2026 Web API maximum search limit is 10
    AI_EVAL_CHUNK_SIZE: 25,
    MAX_AI_EVAL_CANDIDATES: 75,
    MIN_INITIAL_SESSION_TRACKS: 20,
    DEFAULT_OPEN_ENDED_SESSION_TRACKS: 30,
    MAX_INITIAL_SESSION_TRACKS: 45,
    MAX_DISPLAYED_QUEUE_ITEMS: 50,
    PREFERRED_TRACK_POPULARITY: 15,
    MIN_TRACK_POPULARITY: 5,
    STARTUP_GRACE_MS: 4000,
    CONVERGENCE_BACKOFF_MS: [350, 750, 1500, 2000, 2400] as const,
    TRANSITION_GUARD_TTL_MS: 7500,
} as const;

