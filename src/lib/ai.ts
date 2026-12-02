import OpenAI from 'openai';
import { GoogleGenAI, ThinkingLevel, type GoogleGenAIOptions } from '@google/genai';
import { DEFAULT_MODELS, PLAYBACK_CONSTANTS } from './constants';
import { AIProvider, ScheduleItem, TrackEvaluation } from './types';
import { normalizeTimeString } from './dj-utils';
import {
    getModelImageSupport,
    migrateGeminiModelName,
    resolveGeminiThinkingLevel,
} from './ai-models';
import {
    extractAIErrorMetadata,
    formatAIException,
    formatAIProviderError,
    isImageNotSupportedError,
} from './ai-errors';

export { formatAIException, formatAIProviderError };
export type { ScheduleItem, TrackEvaluation };

const DEFAULT_AI_TIMEOUT_MS = 60_000;

export interface GeminiInteractionTextContent {
    type: 'text';
    text: string;
}

export interface GeminiInteractionImageContent {
    type: 'image';
    data: string;
    mime_type: string;
}

export type GeminiInteractionInput =
    | string
    | Array<GeminiInteractionTextContent | GeminiInteractionImageContent>;

export interface GeminiInteractionRequest {
    model: string;
    input: GeminiInteractionInput;
    system_instruction?: string;
    store?: boolean;
    response_format?: {
        type: 'text';
        mime_type: 'application/json';
        schema?: Record<string, unknown>;
    };
    generation_config?: {
        thinking_level?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
    };
}

export interface GeminiInteractionStepContent {
    type?: string;
    text?: string;
}

export interface GeminiInteractionStepError {
    code?: number;
    message?: string;
}

export interface GeminiInteractionStep {
    type?: string;
    content?: GeminiInteractionStepContent[];
    error?: GeminiInteractionStepError;
}

export interface GeminiInteractionErrorItem {
    code?: string;
    message?: string;
}

export interface GeminiInteractionResponse {
    status?: string;
    output_text?: string;
    errors?: GeminiInteractionErrorItem[];
    steps?: GeminiInteractionStep[];
}

export interface GeminiGenerateContentRequest {
    model: string;
    contents: Array<{
        role: 'user';
        parts: Array<
            | { text: string }
            | { inlineData: { mimeType: string; data: string } }
        >;
    }>;
    config?: {
        thinkingConfig?: { thinkingLevel: ThinkingLevel };
        abortSignal?: AbortSignal;
        httpOptions?: { timeout?: number };
    };
}

export interface GeminiClientLike {
    interactions: {
        create(
            params: GeminiInteractionRequest,
            options?: { timeout_ms?: number; signal?: AbortSignal }
        ): Promise<GeminiInteractionResponse>;
    };
    models?: {
        generateContent(
            params: GeminiGenerateContentRequest
        ): Promise<{ text?: string }>;
    };
}

export interface AIServiceOptions {
    geminiClient?: GeminiClientLike;
    timeoutMs?: number;
    httpOptions?: GoogleGenAIOptions['httpOptions'];
}

// Prompt Template
const SYSTEM_PROMPT = `
# Role
You are ContextDJ, an expert radio DJ and music curator. Your mission is to analyze user requests, understand the emotional and situational context (time of day, mood, activity), and design a seamless music schedule.

# Design Principles
1. **Immediate Response (Start Now)**: If the user's request is a general mood or activity (e.g., "I want to relax", "Chill time"), the first item in the schedule MUST start from the current time provided in the context. Do not wait for a typical time (like 12:00) unless explicitly requested.
2. **Seamless Flow & Transitions**: Ensure a logical flow between time blocks. The mood and energy should transition smoothly (e.g., transitioning from high-energy afternoon beats to low-key lounge music in the evening).
3. **Future Preference**: If the user explicitly mentions "future only", "tonight", or a specific future time, you may skip the current time for the initial block.

# Spotify Query Generation Rules
- **Hybrid Query Strategy**:
  - **Specific Artists/Songs**: Use their exact native spelling (e.g., artist:"宇多田ヒカル", artist:"Tatsuro Yamashita").
  - **Broad Genres/Moods/Vibes**: ALWAYS use English keywords, as Spotify's search performs best with them (e.g., genre:jazz, genre:rnb, vibe:chill).
  - **Mix**: Provide a mix of specific and broad queries to give the player a diverse candidate pool.
- **Anchor Tracks (Representative Seeds)**:
  - For each block, provide 2 to 3 iconic, well-known songs or artists that epitomize the desired mood and texture in the anchorTracks field (e.g., ["Plastic Love - Mariya Takeuchi", "Sparkle - Tatsuro Yamashita"]).
- **Query Density & Variety**: Provide 4 to 6 distinct, non-repetitive search queries per block so the curator can assemble a generous, multi-hour playlist. Do not repeat the same keywords within a block.
- **Explicit Artist Request (MANDATORY)**:
  - If the user explicitly asks for a specific artist (e.g., "u-fullさんの曲を聴きたい", "Mr.Childrenが聴きたい"), that artist MUST be the absolute central focus.
  - At least 2 to 3 queries in the block MUST strictly target that artist with exact double quotes (e.g., artist:"u-full", "u-full").
  - Do NOT dilute or replace the requested artist with generic genre queries. The requested artist's tracks must dominate the session.
  - In priorityTrack, specify the exact artist with artist: prefix (e.g., artist:"u-full") so their original song plays first.
- **Priority Track**: If the user explicitly requests a specific song or artist, or if a block has an iconic starting track (e.g., "Crab" -> "渚にまつわるエトセトラ"), specify it in the priorityTrack field with a precise query (e.g., track:"Plastic Love" artist:"Mariya Takeuchi", or artist:"u-full").

# DJ Thought Rules
- Detect the language of the user's request. Write the thought field in that exact language.
- Speak in a friendly, sophisticated, and passionate radio-DJ tone. Explain the vibe of the selection and the flow of the transition.

# Output Format (MANDATORY)
You MUST return valid JSON (either a JSON array of blocks or a JSON object with a "schedule" array).
Each schedule block MUST contain:
- start: 24-hour time in "HH:mm" format (e.g., "14:00", "09:30"). Never use 12-hour or AM/PM.
- end: 24-hour time in "HH:mm" format (e.g., "18:00", "23:00"). Never use 12-hour or AM/PM.
- queries: array of 4 to 6 search strings for Spotify.
- anchorTracks: array of 2 to 3 iconic songs or artists representing the vibe.
- priorityTrack: optional exact track query (e.g. track:"Song" artist:"Artist").
- thought: radio DJ's intent and vibe description in the user's language.
`;

const SCHEDULE_RESPONSE_SCHEMA: Record<string, unknown> = {
    type: 'array',
    description: 'Timeline schedule of DJ sets.',
    items: {
        type: 'object',
        properties: {
            start: { type: 'string' },
            end: { type: 'string' },
            queries: {
                type: 'array',
                items: { type: 'string' },
            },
            anchorTracks: {
                type: 'array',
                description: '2-3 iconic songs or artists that represent the vibe of this block.',
                items: { type: 'string' },
            },
            priorityTrack: { type: 'string' },
            thought: { type: 'string' },
        },
        required: ['start', 'end', 'queries', 'thought'],
    },
};

const TRACK_EVAL_RESPONSE_SCHEMA: Record<string, unknown> = {
    type: 'array',
    description: 'Array of evaluated tracks matching the criteria.',
    items: {
        type: 'object',
        properties: {
            index: { type: 'integer' },
            score: { type: 'integer' },
            vibeTag: { type: 'string' },
            selectionReason: { type: 'string' },
            estimatedBpm: { type: 'integer' },
            energy: { type: 'integer', description: '1 to 10 intensity' },
            stage: { type: 'string', enum: ['intro', 'build', 'peak', 'outro'] },
        },
        required: ['index', 'score', 'vibeTag', 'selectionReason'],
    },
};

const FAILED_INTERACTION_STATUSES = new Set([
    'failed',
    'cancelled',
    'incomplete',
    'budget_exceeded',
]);

export interface RawScheduleItem {
    start?: string;
    end?: string;
    query?: string;
    queries?: string[];
    anchorTracks?: string[];
    priorityTrack?: string;
    thought?: string;
}

export interface RawTrackEvaluation {
    index?: number;
    score?: number;
    vibeTag?: string;
    selectionReason?: string;
    estimatedBpm?: number;
    energy?: number;
    stage?: string;
}

const VALID_STAGES = new Set<TrackEvaluation['stage']>(['intro', 'build', 'peak', 'outro']);

function isValidStage(stage: unknown): stage is NonNullable<TrackEvaluation['stage']> {
    return typeof stage === 'string' && VALID_STAGES.has(stage as TrackEvaluation['stage']);
}

function createAbortError(cause?: unknown): Error {
    if (cause instanceof Error && cause.name === 'AbortError') {
        return cause;
    }
    const err = new Error('Image analysis aborted');
    err.name = 'AbortError';
    return err;
}

function shouldFallbackToGenerateContent(err: unknown): boolean {
    const { status, detail, errorName } = extractAIErrorMetadata(err);

    // Never fall back on auth/key/quota/rate-limit/server/timeout/abort/incomplete failures
    if (
        status === 401 ||
        status === 403 ||
        status === 429 ||
        (status !== undefined && status >= 500)
    ) {
        return false;
    }

    if (
        /api_key_invalid|api_key_expired|api key expired|api_key_service_blocked|api key not valid|invalid api key|unauthorized|permission_denied|forbidden|unauthenticated|resource_exhausted|quota exceeded|rate limit|too many requests/i.test(
            detail
        )
    ) {
        return false;
    }

    if (
        (errorName && /^(AbortError|TimeoutError|APIUserAbortError)$/i.test(errorName)) ||
        /timed?\s*out|timeout|aborted|abort/i.test(detail)
    ) {
        return false;
    }

    if (/\b(incomplete|budget_exceeded|cancelled)\b/i.test(detail)) {
        return false;
    }

    return (
        isImageNotSupportedError(detail) ||
        status === 404 ||
        status === 400 ||
        /\binvalid_argument\b|\bbad request\b|\bnot_found\b|\binteractions?\b.*\b(?:not\s+(?:supported|available|enabled)|unsupported)\b|\bdoes\s+not\s+support\s+interactions?\b/i.test(
            detail
        )
    );
}

function wrapGoogleGenAIClient(sdkClient: GoogleGenAI): GeminiClientLike {
    return {
        interactions: {
            create: async (params, options) => {
                const sdkOptions: {
                    timeout_ms?: number;
                    fetchOptions?: { signal?: AbortSignal };
                } = {};
                if (options?.timeout_ms !== undefined) {
                    sdkOptions.timeout_ms = options.timeout_ms;
                }
                if (options?.signal) {
                    let effectiveSignal = options.signal;
                    if (
                        options.timeout_ms !== undefined &&
                        options.timeout_ms > 0 &&
                        typeof AbortSignal !== 'undefined' &&
                        typeof AbortSignal.any === 'function' &&
                        typeof AbortSignal.timeout === 'function'
                    ) {
                        effectiveSignal = AbortSignal.any([
                            options.signal,
                            AbortSignal.timeout(options.timeout_ms),
                        ]);
                    }
                    sdkOptions.fetchOptions = { signal: effectiveSignal };
                }

                const interaction = await sdkClient.interactions.create(
                    params,
                    Object.keys(sdkOptions).length > 0 ? sdkOptions : undefined
                );
                const steps: GeminiInteractionStep[] = Array.isArray(interaction.steps)
                    ? interaction.steps.map((step) => {
                          if (!step || typeof step !== 'object') {
                              return {};
                          }
                          const mapped: GeminiInteractionStep = {
                              type: typeof step.type === 'string' ? step.type : undefined,
                          };
                          if ('content' in step && Array.isArray(step.content)) {
                              mapped.content = step.content.map((item) => {
                                  if (!item || typeof item !== 'object') return {};
                                  return {
                                      type: typeof item.type === 'string' ? item.type : undefined,
                                      text: 'text' in item && typeof item.text === 'string' ? item.text : undefined,
                                  };
                              });
                          }
                          if ('error' in step && step.error && typeof step.error === 'object') {
                              mapped.error = {
                                  code: typeof step.error.code === 'number' ? step.error.code : undefined,
                                  message: typeof step.error.message === 'string' ? step.error.message : undefined,
                              };
                          }
                          return mapped;
                      })
                    : [];
                return {
                    status: interaction.status,
                    output_text: interaction.output_text,
                    errors: interaction.errors,
                    steps,
                };
            },
        },
        models: {
            generateContent: async (params) => {
                const response = await sdkClient.models.generateContent(params);
                return { text: response.text };
            },
        },
    };
}

export class AIService {
    private openai?: OpenAI;
    private geminiClient?: GeminiClientLike;
    private backend: AIProvider = 'gemini';
    private modelName: string = DEFAULT_MODELS.GEMINI;
    private timeoutMs: number = DEFAULT_AI_TIMEOUT_MS;

    constructor(
        backend: AIProvider,
        apiKey: string,
        modelName?: string,
        options?: AIServiceOptions
    ) {
        this.backend = backend;
        this.timeoutMs = options?.timeoutMs && options.timeoutMs > 0
            ? options.timeoutMs
            : DEFAULT_AI_TIMEOUT_MS;

        const trimmedModel = modelName?.trim();
        if (backend === 'openai') {
            this.modelName = trimmedModel || DEFAULT_MODELS.OPENAI;
        } else {
            this.modelName = trimmedModel
                ? migrateGeminiModelName(trimmedModel).model
                : DEFAULT_MODELS.GEMINI;
        }

        const trimmedKey = apiKey.trim();
        if (backend === 'openai') {
            if (trimmedKey) {
                this.openai = new OpenAI({
                    apiKey: trimmedKey,
                    dangerouslyAllowBrowser: true, // Client-side BYOK usage
                });
            }
        } else if (options?.geminiClient) {
            this.geminiClient = options.geminiClient;
        } else if (trimmedKey) {
            this.geminiClient = wrapGoogleGenAIClient(
                new GoogleGenAI({
                    apiKey: trimmedKey,
                    apiVersion: 'v1beta',
                    ...(options?.httpOptions ? { httpOptions: options.httpOptions } : {}),
                })
            );
        }
    }

    private lastFilterError: string | null = null;
    private lastFilterHadChunkError = false;

    getModelName(): string {
        return this.modelName;
    }

    getLastFilterError(): string | null {
        return this.lastFilterError;
    }

    hadChunkFilterError(): boolean {
        return this.lastFilterHadChunkError;
    }

    private static stripMarkdownCodeBlock(text: string): string {
        const trimmed = text.trim();
        if (trimmed.startsWith('```')) {
            return trimmed
                .replace(/^```[a-z0-9_-]*\s*/i, '')
                .replace(/\s*```$/, '')
                .trim();
        }
        return trimmed
            .replace(/```[a-z0-9_-]*\s*/gi, '')
            .replace(/```/g, '')
            .trim();
    }

    private extractGeminiInteractionText(
        interaction: GeminiInteractionResponse,
        operationLabel: string
    ): string {
        const status = interaction.status;
        if (status && FAILED_INTERACTION_STATUSES.has(status)) {
            const detailParts: string[] = [];
            if (Array.isArray(interaction.errors)) {
                for (const errItem of interaction.errors) {
                    const msg = [errItem.code, errItem.message].filter(Boolean).join(': ').trim();
                    if (msg) detailParts.push(msg);
                }
            }
            if (Array.isArray(interaction.steps)) {
                for (const step of interaction.steps) {
                    if (step.type === 'model_output' && step.error) {
                        const stepMsg = [
                            step.error.code !== undefined ? String(step.error.code) : undefined,
                            step.error.message,
                        ]
                            .filter(Boolean)
                            .join(': ')
                            .trim();
                        if (stepMsg) detailParts.push(stepMsg);
                    }
                }
            }
            const detailText = detailParts.length > 0
                ? `${operationLabel} ${status}: ${detailParts.join('; ')}`
                : `${operationLabel} ${status}`;
            throw formatAIProviderError('gemini', this.modelName, undefined, '', detailText);
        }

        const directText = typeof interaction.output_text === 'string'
            ? interaction.output_text.trim()
            : '';
        if (directText) {
            return directText;
        }

        if (Array.isArray(interaction.steps)) {
            const stepTexts: string[] = [];
            for (const step of interaction.steps) {
                if (step?.type === 'model_output' && Array.isArray(step.content)) {
                    for (const contentItem of step.content) {
                        if (contentItem?.type === 'text' && typeof contentItem.text === 'string') {
                            stepTexts.push(contentItem.text);
                        }
                    }
                }
            }
            const joined = stepTexts.join('').trim();
            if (joined) {
                return joined;
            }
        }

        throw formatAIProviderError(
            'gemini',
            this.modelName,
            undefined,
            '',
            `${operationLabel} returned an empty response`
        );
    }

    private async requestStructuredText(options: {
        systemPrompt: string;
        userPrompt: string;
        geminiSchema: Record<string, unknown>;
        task: 'schedule' | 'filter';
    }): Promise<string> {
        if (this.backend === 'openai') {
            if (!this.openai) {
                throw formatAIProviderError(
                    'openai',
                    this.modelName,
                    401,
                    'Unauthorized',
                    'OpenAI API key is not configured'
                );
            }
            try {
                const completion = await this.openai.chat.completions.create(
                    {
                        messages: [
                            { role: 'system', content: options.systemPrompt },
                            { role: 'user', content: options.userPrompt },
                        ],
                        model: this.modelName,
                        response_format: { type: 'json_object' },
                    },
                    { timeout: this.timeoutMs }
                );
                const content = completion.choices[0]?.message?.content?.trim() || '';
                if (!content) {
                    throw formatAIProviderError(
                        'openai',
                        this.modelName,
                        undefined,
                        '',
                        'OpenAI returned an empty response'
                    );
                }
                return AIService.stripMarkdownCodeBlock(content);
            } catch (err) {
                throw formatAIException('openai', this.modelName, err);
            }
        }

        if (!this.geminiClient) {
            throw formatAIProviderError(
                'gemini',
                this.modelName,
                401,
                'Unauthorized',
                'Gemini API key is not configured'
            );
        }

        try {
            const thinkingLevel = resolveGeminiThinkingLevel(this.modelName, options.task);
            const interaction = await this.geminiClient.interactions.create(
                {
                    model: this.modelName,
                    store: false,
                    system_instruction: options.systemPrompt,
                    input: options.userPrompt,
                    response_format: {
                        type: 'text',
                        mime_type: 'application/json',
                        schema: options.geminiSchema,
                    },
                    ...(thinkingLevel
                        ? { generation_config: { thinking_level: thinkingLevel } }
                        : {}),
                },
                { timeout_ms: this.timeoutMs }
            );
            const text = this.extractGeminiInteractionText(interaction, 'Gemini interaction');
            return AIService.stripMarkdownCodeBlock(text);
        } catch (err) {
            throw formatAIException('gemini', this.modelName, err);
        }
    }

    async generateSchedule(
        userRequest: string,
        currentSchedule?: ScheduleItem[],
        personalContext?: string
    ): Promise<ScheduleItem[]> {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const weekday = now.toLocaleDateString('en-US', { weekday: 'long' });
        const timeStr = now.toLocaleTimeString('en-US', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
        });

        const fullContextStr = `${year}-${month}-${day} (${weekday}) ${timeStr}`;
        let contextInfo = `Current Context: ${fullContextStr}\nUser Request: ${userRequest}`;

        if (personalContext && personalContext.trim().length > 0) {
            contextInfo += `\n\n# Preferences (Strict)\n${personalContext}`;
        }

        if (currentSchedule && currentSchedule.length > 0) {
            const sanitizedExisting = currentSchedule.map(({ scheduledStartAt: _omit, ...rest }) => {
                void _omit;
                return rest;
            });
            contextInfo += `\n\nExisting Schedule:\n${JSON.stringify(sanitizedExisting)}`;
            contextInfo += `\n\n# Task: Merge Request into Schedule
1. **Prioritize New Request**: Overwrite conflicting time slots.
2. **Keep Existing**: Retain non-conflicting slots.
3. **Split Slots**: If needed (e.g. 14:00-16:00 + req@15:00 -> 14-15 (old) & 15-16 (new)).
4. **Output**: Return COMPLETE updated schedule.`;
        }

        try {
            const cleanJson = await this.requestStructuredText({
                systemPrompt: SYSTEM_PROMPT,
                userPrompt: contextInfo,
                geminiSchema: SCHEDULE_RESPONSE_SCHEMA,
                task: 'schedule',
            });

            let schedule: unknown;
            try {
                schedule = JSON.parse(cleanJson);
            } catch (parseError) {
                console.error('JSON Parse Failed. Input:', cleanJson);
                throw formatAIException(this.backend, this.modelName, parseError, 'Schedule JSON parse');
            }

            // Normalize response structure (array or object-wrapped array)
            let list: RawScheduleItem[] = [];
            if (Array.isArray(schedule)) {
                list = schedule as RawScheduleItem[];
            } else if (typeof schedule === 'object' && schedule !== null) {
                const scheduleObj = schedule as Record<string, unknown>;
                const candidate =
                    scheduleObj.schedule ||
                    scheduleObj.items ||
                    scheduleObj.list ||
                    scheduleObj.timeline ||
                    scheduleObj.blocks ||
                    Object.values(scheduleObj).find((v) => Array.isArray(v));
                if (Array.isArray(candidate)) {
                    list = candidate as RawScheduleItem[];
                }
            }

            return list
                .filter((item): item is RawScheduleItem => Boolean(item && typeof item === 'object'))
                .map((item) => {
                    const cleanedQueries = Array.isArray(item.queries)
                        ? item.queries
                              .filter((q): q is string => typeof q === 'string')
                              .map((q) => q.trim())
                              .filter(Boolean)
                        : [];
                    const cleanedSingleQuery =
                        typeof item.query === 'string' ? item.query.trim() : '';
                    const cleanedPriority =
                        typeof item.priorityTrack === 'string'
                            ? item.priorityTrack.trim()
                            : undefined;
                    const fallbackQuery =
                        cleanedSingleQuery || cleanedPriority || userRequest.trim();
                    const resolvedQueries =
                        cleanedQueries.length > 0
                            ? cleanedQueries
                            : fallbackQuery
                              ? [fallbackQuery]
                              : [];
                    return {
                        ...item,
                        start: normalizeTimeString(item.start || '00:00'),
                        end: normalizeTimeString(item.end || '23:59'),
                        query: cleanedSingleQuery || resolvedQueries[0] || '',
                        queries: resolvedQueries,
                        ...(cleanedPriority ? { priorityTrack: cleanedPriority } : {}),
                        userRequest,
                    };
                })
                .filter((item) => item.queries.length > 0 || Boolean(item.query));
        } catch (error) {
            console.error('AI Generation Error:', error);
            throw error;
        }
    }

    private buildFallbackTrackEvaluations(
        userRequest: string,
        tracks: { name: string; artist: string; album?: string; id: string }[],
        thought?: string
    ): TrackEvaluation[] {
        const cleanReq = userRequest
            .replace(/[^\w\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g, '')
            .slice(0, 10);
        const fallbackTag = cleanReq ? `#${cleanReq}` : '#名曲セレクト';
        const fallbackReason = thought
            ? `${thought}`
            : `${userRequest} の雰囲気に合わせたセレクトです。`;

        return tracks.map((t) => ({
            id: t.id,
            score: 70,
            vibeTag: fallbackTag,
            selectionReason: fallbackReason,
        }));
    }

    private async evaluateTrackChunkWithAI(
        userRequest: string,
        candidatesToEval: { name: string; artist: string; album?: string; id: string }[],
        thought?: string,
        personalPreference?: string
    ): Promise<TrackEvaluation[]> {
        const trackListStr = candidatesToEval
            .map(
                (t, i) =>
                    `${i}: "${t.name}" by ${t.artist}${t.album ? ` (Album: "${t.album}")` : ''}`
            )
            .join('\n');
        const trimmedPref = personalPreference?.trim() || '';
        const prefCriteriaLine = trimmedPref
            ? `0. **User's Universal Preferences (HIGHEST PRIORITY - STRICTLY ENFORCE)**:\n   - Strictly enforce the User's Universal Preferences across every candidate. If they exclude specific artists, vocal styles, genres, or eras, score any violating track below 30 so it is excluded. If they explicitly welcome specific formats (e.g., live recordings, acoustic covers, instrumental versions), override default penalties for those formats.\n`
            : '';
        const prompt = `
# Role
You are an expert music curator, critic, and radio DJ assistant.

# Task
Evaluate if the following candidate tracks from Spotify match the User's Request and the DJ's Intent.
Use your internal musical knowledge and the provided track, artist, and **album names** to make an intelligent, discerning judgment for each track.

# Criteria for Evaluation
${prefCriteriaLine}1. **Intelligent Quality & Context Verification (CRITICAL)**:
   - Carefully inspect the **track title, artist name, and album title**.
   - Discern between authentic artist releases vs generic production music, advertising/commercial BGM (e.g. "動画広告用音楽", "Music for advertising"), relaxation/sleep loops, sound effect tracks, or practice jam/backing tracks. Exclude or heavily penalize generic non-artist content unless explicitly requested.
   - Exclude "music box" (オルゴール), "karaoke" (カラオケ), and amateur instrumental cover versions of popular songs. We want the original artist's track.
   - Exclude low-quality live bootlegs, audiobooks, or podcasts (unless live recordings are explicitly requested in User Request or User's Universal Preferences).
2. **Artist Match (STRICT)**:
   - If the user explicitly mentions an artist, prioritize or strictly require them. Give their original tracks a 90-100 score and exclude cover versions by other artists.
3. **Musical Vibe, Style & Energy Alignment**:
   - Consider the genre, tempo, instrumentation, and emotional intensity. Ensure the track matches the mood described in the User Request and DJ Intent.

# Output Requirements
For each acceptable track (score >= 50):
- index: Track index from the list (integer).
- score: Integer between 0 and 100 representing fit (90-100: perfect iconic fit, 70-89: great fit, 50-69: acceptable vibe). Exclude tracks scoring below 50.
- vibeTag: A short Japanese hashtag describing the vibe (e.g. "#夕暮れチル", "#都会派グルーヴ", "#激情ロックバラード", "#深夜の静寂").
- selectionReason: A concise one-sentence reason in Japanese explaining why this song fits the context and how its sound/instrumentation aligns with the mood.
- estimatedBpm: Estimated tempo in BPM (integer, e.g. 84, 120).
- energy: An integer from 1 to 10 representing musical energy/intensity (1: very calm/ambient, 5: moderate groove, 10: high octane/peak energy).
- stage: The role of this track in a DJ set. Exactly one of: "intro" (opening mood), "build" (rising rhythm/energy), "peak" (climax/anthem), "outro" (smooth cooldown/closing).

# Input
- User Request: "${userRequest.replace(/"/g, "'")}"
${thought ? `- DJ Intent: "${thought.replace(/"/g, "'")}"` : ''}
${trimmedPref ? `- User's Universal Preferences (STRICT): "${trimmedPref.replace(/"/g, "'")}"` : ''}
- Found Tracks:
${trackListStr}
`;

        const cleanJson = await this.requestStructuredText({
            systemPrompt:
                'You evaluate music candidates and output a JSON object { "evaluations": [...] } (or JSON array) of evaluated tracks with fields: index, score, vibeTag, selectionReason, estimatedBpm, energy, stage.',
            userPrompt: prompt,
            geminiSchema: TRACK_EVAL_RESPONSE_SCHEMA,
            task: 'filter',
        });

        let parsed: unknown;
        try {
            parsed = JSON.parse(cleanJson);
        } catch (parseError) {
            console.error('Track filter JSON Parse Failed. Input:', cleanJson);
            throw formatAIException(
                this.backend,
                this.modelName,
                parseError,
                'Track filter JSON parse'
            );
        }

        let rawItems: RawTrackEvaluation[] = [];
        if (Array.isArray(parsed)) {
            rawItems = parsed as RawTrackEvaluation[];
        } else if (parsed && typeof parsed === 'object') {
            const parsedObj = parsed as Record<string, unknown>;
            const candidate =
                parsedObj.evaluations ||
                parsedObj.tracks ||
                parsedObj.matches ||
                parsedObj.items ||
                Object.values(parsedObj).find((v) => Array.isArray(v));
            if (Array.isArray(candidate)) {
                rawItems = candidate as RawTrackEvaluation[];
            }
        }

        return rawItems
            .filter(
                (item): item is RawTrackEvaluation & { index: number } =>
                    typeof item.index === 'number' &&
                    Number.isInteger(item.index) &&
                    item.index >= 0 &&
                    item.index < candidatesToEval.length
            )
            .map((item) => ({
                id: candidatesToEval[item.index].id,
                score: typeof item.score === 'number' ? item.score : 70,
                vibeTag:
                    item.vibeTag && item.vibeTag.startsWith('#')
                        ? item.vibeTag
                        : item.vibeTag
                          ? `#${item.vibeTag}`
                          : '#注目トラック',
                selectionReason: item.selectionReason || 'ムードに合わせた選曲です。',
                estimatedBpm:
                    typeof item.estimatedBpm === 'number' ? item.estimatedBpm : undefined,
                energy:
                    typeof item.energy === 'number'
                        ? Math.max(1, Math.min(10, item.energy))
                        : 5,
                stage: isValidStage(item.stage) ? item.stage : undefined,
            }));
    }

    async filterTracksWithAI(
        userRequest: string,
        tracks: { name: string; artist: string; album?: string; id: string }[],
        thought?: string,
        personalPreference?: string
    ): Promise<TrackEvaluation[]> {
        this.lastFilterError = null;
        this.lastFilterHadChunkError = false;
        if (tracks.length === 0) return [];

        // Cap total candidates and evaluate in parallel chunks of 25 so output JSON stays well-bounded
        // while avoiding discarding candidates beyond index 24.
        const cappedCandidates = tracks.slice(0, PLAYBACK_CONSTANTS.MAX_AI_EVAL_CANDIDATES);
        const chunkSize = PLAYBACK_CONSTANTS.AI_EVAL_CHUNK_SIZE;
        const chunks: { name: string; artist: string; album?: string; id: string }[][] = [];
        for (let i = 0; i < cappedCandidates.length; i += chunkSize) {
            chunks.push(cappedCandidates.slice(i, i + chunkSize));
        }

        const chunkResults = await Promise.all(
            chunks.map(async (chunk) => {
                try {
                    const evaluations = await this.evaluateTrackChunkWithAI(
                        userRequest,
                        chunk,
                        thought,
                        personalPreference
                    );
                    return { ok: true as const, evaluations };
                } catch (error) {
                    console.error('AI Filtering Error:', error);
                    const errMsg = error instanceof Error ? error.message : String(error);
                    return {
                        ok: false as const,
                        errorMessage: errMsg,
                        evaluations: this.buildFallbackTrackEvaluations(userRequest, chunk, thought),
                    };
                }
            })
        );

        this.lastFilterHadChunkError = chunkResults.some((r) => !r.ok);

        const allFailed = chunkResults.every((r) => !r.ok);
        if (allFailed) {
            const firstFailed = chunkResults.find((r) => !r.ok);
            if (firstFailed && !firstFailed.ok) {
                this.lastFilterError = firstFailed.errorMessage;
            }
            return this.buildFallbackTrackEvaluations(userRequest, tracks, thought);
        }

        const succeededEvaluations = chunkResults
            .filter((r): r is { ok: true; evaluations: TrackEvaluation[] } => r.ok)
            .flatMap((r) => r.evaluations);

        // Only supplement from failed-chunk fallback when succeeded chunks yielded fewer than 5 tracks;
        // otherwise keep the playlist strictly AI-curated without unfiltered fallback tracks.
        if (succeededEvaluations.length >= 5) {
            return succeededEvaluations;
        }

        const fallbackSupplement = chunkResults
            .filter((r) => !r.ok)
            .flatMap((r) => r.evaluations)
            .slice(0, 5 - succeededEvaluations.length);

        return [...succeededEvaluations, ...fallbackSupplement];
    }

    async analyzeImage(
        base64Image: string,
        mimeType: string,
        options?: { signal?: AbortSignal }
    ): Promise<string> {
        const VISION_PROMPT = `
Analyze the visual scene in this image and translate its mood into music curation concepts.
Instructions:
- Observe colors, light, textures, emotions, and overall atmosphere.
- Synthesize these visual elements into a future-looking, highly evocative Japanese sentence that describes the scene and directly suggests the appropriate musical texture (e.g., instrumentation, tempo, mood, genre).
- Example: "黄金色の柔らかな夕陽が差し込む静かな部屋。温かみのあるアコースティックギターと、BPM70程度のゆったりとしたローファイビーツが溶け合う穏やかな空間。"
- Output ONLY the sentence. Do not include headers, quotes, or preambles.
`;

        try {
            if (options?.signal?.aborted) {
                throw createAbortError();
            }

            const modelSupport = getModelImageSupport(this.backend, this.modelName);
            if (!modelSupport.supported) {
                throw formatAIProviderError(
                    this.backend,
                    this.modelName,
                    400,
                    'Bad Request',
                    `${modelSupport.reasonEn} (${modelSupport.reasonJa})`
                );
            }

            const trimmedBase64 = typeof base64Image === 'string' ? base64Image.trim() : '';
            const trimmedMimeType = typeof mimeType === 'string' ? mimeType.trim() : '';
            if (!trimmedBase64 || !trimmedMimeType) {
                throw new Error(
                    'Image data and MIME type are required for vision analysis. (画像データまたはMIMEタイプが空です)'
                );
            }

            if (this.backend === 'openai') {
                if (!this.openai) {
                    throw formatAIProviderError(
                        'openai',
                        this.modelName,
                        401,
                        'Unauthorized',
                        'OpenAI API key is not configured for Vision'
                    );
                }
                try {
                    const response = await this.openai.chat.completions.create(
                        {
                            model: this.modelName || DEFAULT_MODELS.OPENAI,
                            messages: [
                                {
                                    role: 'user',
                                    content: [
                                        { type: 'text', text: VISION_PROMPT },
                                        {
                                            type: 'image_url',
                                            image_url: {
                                                url: `data:${trimmedMimeType};base64,${trimmedBase64}`,
                                            },
                                        },
                                    ],
                                },
                            ],
                        },
                        { timeout: this.timeoutMs, signal: options?.signal }
                    );
                    const description = response.choices[0]?.message?.content?.trim() || '';
                    if (!description) {
                        throw formatAIProviderError(
                            'openai',
                            this.modelName,
                            undefined,
                            '',
                            'OpenAI vision returned an empty response'
                        );
                    }
                    return description;
                } catch (err) {
                    if (options?.signal?.aborted) {
                        throw createAbortError(err);
                    }
                    throw formatAIException('openai', this.modelName, err);
                }
            }

            if (!this.geminiClient) {
                throw formatAIProviderError(
                    'gemini',
                    this.modelName,
                    401,
                    'Unauthorized',
                    'Gemini API key is not configured for Vision'
                );
            }

            try {
                const thinkingLevel = resolveGeminiThinkingLevel(this.modelName, 'vision');
                const interaction = await this.geminiClient.interactions.create(
                    {
                        model: this.modelName,
                        store: false,
                        input: [
                            { type: 'text', text: VISION_PROMPT },
                            { type: 'image', data: trimmedBase64, mime_type: trimmedMimeType },
                        ],
                        ...(thinkingLevel
                            ? { generation_config: { thinking_level: thinkingLevel } }
                            : {}),
                    },
                    {
                        timeout_ms: this.timeoutMs,
                        ...(options?.signal ? { signal: options.signal } : {}),
                    }
                );
                return this.extractGeminiInteractionText(interaction, 'Gemini vision interaction');
            } catch (err) {
                if (options?.signal?.aborted) {
                    throw createAbortError(err);
                }

                const generateContentFn = this.geminiClient.models?.generateContent;
                if (generateContentFn && shouldFallbackToGenerateContent(err)) {
                    try {
                        const thinkingLevel = resolveGeminiThinkingLevel(this.modelName, 'vision');
                        const fallbackThinkingLevel =
                            thinkingLevel === 'low'
                                ? ThinkingLevel.LOW
                                : thinkingLevel === 'minimal'
                                  ? ThinkingLevel.MINIMAL
                                  : undefined;
                        const fallbackResponse = await generateContentFn({
                            model: this.modelName,
                            contents: [
                                {
                                    role: 'user',
                                    parts: [
                                        { text: VISION_PROMPT },
                                        {
                                            inlineData: {
                                                mimeType: trimmedMimeType,
                                                data: trimmedBase64,
                                            },
                                        },
                                    ],
                                },
                            ],
                            config: {
                                ...(fallbackThinkingLevel !== undefined
                                    ? { thinkingConfig: { thinkingLevel: fallbackThinkingLevel } }
                                    : {}),
                                ...(options?.signal ? { abortSignal: options.signal } : {}),
                                httpOptions: { timeout: this.timeoutMs },
                            },
                        });
                        const fallbackText =
                            typeof fallbackResponse.text === 'string'
                                ? fallbackResponse.text.trim()
                                : '';
                        if (!fallbackText) {
                            throw formatAIProviderError(
                                'gemini',
                                this.modelName,
                                undefined,
                                '',
                                'Gemini vision returned an empty response'
                            );
                        }
                        return fallbackText;
                    } catch (fallbackErr) {
                        if (options?.signal?.aborted) {
                            throw createAbortError(fallbackErr);
                        }
                        throw formatAIException('gemini', this.modelName, fallbackErr);
                    }
                }

                throw formatAIException('gemini', this.modelName, err);
            }
        } catch (e) {
            console.error('Vision Analysis Failed:', e);
            throw e;
        }
    }
}
