import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractCodeFromInput, getValidSpotifyToken } from '../src/cli/auth';
import { isConfigured, CLIConfig, loadConfig } from '../src/cli/config';
import { resolveSetupAIConfig } from '../src/cli/setup';
import { DEFAULT_MODELS } from '../src/lib/constants';

describe('CLI Auth - extractCodeFromInput', () => {
    test('extracts code from full redirect URL with query params', () => {
        const url = 'http://127.0.0.1:8888/callback?code=AQD123456789&state=secret_state';
        const extracted = extractCodeFromInput(url);
        assert.strictEqual(extracted, 'AQD123456789');
    });

    test('extracts code when code param is preceded by other params', () => {
        const url = 'http://127.0.0.1:8888/callback?state=secret_state&code=AQD_abc_xyz';
        const extracted = extractCodeFromInput(url);
        assert.strictEqual(extracted, 'AQD_abc_xyz');
    });

    test('extracts raw code when user pastes code directly without URL', () => {
        const rawCode = 'AQD_plain_code_value';
        const extracted = extractCodeFromInput(rawCode);
        assert.strictEqual(extracted, 'AQD_plain_code_value');
    });

    test('handles leading/trailing whitespace gracefully', () => {
        const urlWithSpaces = '   http://127.0.0.1:8888/callback?code=TRIMMED_CODE   ';
        const extracted = extractCodeFromInput(urlWithSpaces);
        assert.strictEqual(extracted, 'TRIMMED_CODE');
    });

    test('validates expectedState on full callback URL and rejects mismatched or missing state', () => {
        const validUrl = 'http://127.0.0.1:8888/callback?code=AQD_VALID&state=expected_123';
        assert.strictEqual(extractCodeFromInput(validUrl, 'expected_123'), 'AQD_VALID');
        assert.strictEqual(extractCodeFromInput('AQD_RAW_CODE', 'expected_123'), 'AQD_RAW_CODE');

        assert.throws(
            () => extractCodeFromInput('http://127.0.0.1:8888/callback?code=AQD_BAD&state=wrong_state', 'expected_123'),
            /state mismatch/i
        );
        assert.throws(
            () => extractCodeFromInput('http://127.0.0.1:8888/callback?code=AQD_NO_STATE', 'expected_123'),
            /state mismatch/i
        );
    });

    test('surfaces explicit OAuth error parameter and rejects bare URLs without code', () => {
        assert.throws(
            () => extractCodeFromInput('http://127.0.0.1:8888/callback?error=access_denied&state=s1', 's1'),
            /access_denied/
        );
        assert.strictEqual(extractCodeFromInput('http://127.0.0.1:8888/callback'), '');
        assert.strictEqual(extractCodeFromInput('   '), '');
    });
});

describe('CLI Config - isConfigured', () => {
    test('returns false for null config', () => {
        assert.strictEqual(isConfigured(null), false);
    });

    test('returns false when Spotify credentials are missing', () => {
        const cfg: CLIConfig = {
            aiProvider: 'gemini',
            aiApiKey: 'test-key',
        };
        assert.strictEqual(isConfigured(cfg), false);
    });

    test('returns false when AI API key is missing', () => {
        const cfg: CLIConfig = {
            spotifyClientId: 'spotify-client-id',
            spotifyRefreshToken: 'spotify-refresh-token',
            aiProvider: 'gemini',
            aiApiKey: '',
        };
        assert.strictEqual(isConfigured(cfg), false);
    });

    test('returns true when both Spotify and AI are configured', () => {
        const cfg: CLIConfig = {
            spotifyClientId: 'spotify-client-id',
            spotifyRefreshToken: 'spotify-refresh-token',
            aiProvider: 'gemini',
            aiApiKey: 'valid-api-key',
        };
        assert.strictEqual(isConfigured(cfg), true);
    });

    test('getValidSpotifyToken refreshes expired token, persists to disk, and mutates in-memory config', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-dj-cli-test-'));
        const tmpConfigPath = path.join(tmpDir, 'config.json');
        const prevEnv = process.env.CONTEXT_DJ_CONFIG;
        const origFetch = globalThis.fetch;
        process.env.CONTEXT_DJ_CONFIG = tmpConfigPath;

        try {
            let fetchCount = 0;
            globalThis.fetch = (async () => {
                fetchCount++;
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        access_token: 'fresh_cli_token_999',
                        token_type: 'Bearer',
                        scope: 'streaming',
                        expires_in: 3600,
                        refresh_token: 'rotated_refresh_token',
                    }),
                } as unknown as Response;
            }) as typeof fetch;

            const config: CLIConfig = {
                spotifyClientId: 'cli_client',
                spotifyRefreshToken: 'initial_refresh',
                spotifyAccessToken: 'expired_token',
                spotifyExpiresAt: Date.now() - 5000,
                aiProvider: 'gemini',
                aiApiKey: 'key_123',
            };

            const token1 = await getValidSpotifyToken(config);
            assert.strictEqual(token1, 'fresh_cli_token_999');
            assert.strictEqual(fetchCount, 1);
            // In-memory config must also be updated so subsequent calls don't re-fetch unnecessarily
            assert.strictEqual(config.spotifyAccessToken, 'fresh_cli_token_999');
            assert.strictEqual(config.spotifyRefreshToken, 'rotated_refresh_token');
            assert.ok((config.spotifyExpiresAt ?? 0) > Date.now());

            // Second call uses updated in-memory token without hitting network again
            const token2 = await getValidSpotifyToken(config);
            assert.strictEqual(token2, 'fresh_cli_token_999');
            assert.strictEqual(fetchCount, 1);

            const diskConfig = loadConfig();
            assert.strictEqual(diskConfig?.spotifyAccessToken, 'fresh_cli_token_999');
        } finally {
            globalThis.fetch = origFetch;
            if (prevEnv === undefined) {
                delete process.env.CONTEXT_DJ_CONFIG;
            } else {
                process.env.CONTEXT_DJ_CONFIG = prevEnv;
            }
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('getValidSpotifyToken formats JSON error_description cleanly on refresh failure', async () => {
        const origFetch = globalThis.fetch;
        try {
            globalThis.fetch = (async () => ({
                ok: false,
                status: 400,
                text: async () => JSON.stringify({ error: 'invalid_grant', error_description: 'Refresh token revoked' }),
            } as unknown as Response)) as typeof fetch;

            const config: CLIConfig = {
                spotifyClientId: 'cli_client',
                spotifyRefreshToken: 'revoked_refresh',
                spotifyAccessToken: 'expired_token',
                spotifyExpiresAt: Date.now() - 1000,
                aiProvider: 'gemini',
                aiApiKey: 'key_123',
            };

            await assert.rejects(
                () => getValidSpotifyToken(config),
                (err: Error) => {
                    assert.match(err.message, /HTTP 400/);
                    assert.match(err.message, /invalid_grant: Refresh token revoked/);
                    return true;
                }
            );
        } finally {
            globalThis.fetch = origFetch;
        }
    });

    test('resolveSetupAIConfig preserves existing provider, custom aiModel, and personalContext on re-setup', () => {
        // 1. Fresh install defaults to Gemini + default Gemini model
        const fresh = resolveSetupAIConfig(null, '', '');
        assert.deepStrictEqual(fresh, {
            aiProvider: 'gemini',
            aiModel: DEFAULT_MODELS.GEMINI,
        });

        // 2. Re-setup with existing OpenAI config + custom model + personalContext when user presses Enter ('')
        const existingOpenAI: CLIConfig = {
            spotifyClientId: 'cid',
            spotifyRefreshToken: 'rt',
            aiProvider: 'openai',
            aiApiKey: 'sk-old',
            aiModel: 'gpt-4.1-custom',
            personalContext: 'Love Bill Evans, no EDM',
        };
        const keptOpenAI = resolveSetupAIConfig(existingOpenAI, '', '');
        assert.deepStrictEqual(keptOpenAI, {
            aiProvider: 'openai',
            aiModel: 'gpt-4.1-custom',
            personalContext: 'Love Bill Evans, no EDM',
        });

        // 3. Switching provider from OpenAI -> Gemini resets aiModel to Gemini default while updating personalContext
        const switchedToGemini = resolveSetupAIConfig(existingOpenAI, '1', '  Prefer solo piano  ');
        assert.deepStrictEqual(switchedToGemini, {
            aiProvider: 'gemini',
            aiModel: DEFAULT_MODELS.GEMINI,
            personalContext: 'Prefer solo piano',
        });

        // 4. Re-setup with legacy Gemini model auto-migrates while preserving Gemini 4 / custom models and explicit override
        const existingLegacyGemini: CLIConfig = {
            spotifyClientId: 'cid',
            spotifyRefreshToken: 'rt',
            aiProvider: 'gemini',
            aiApiKey: 'AIza-old',
            aiModel: 'gemini-2.5-flash',
        };
        assert.deepStrictEqual(resolveSetupAIConfig(existingLegacyGemini, '', ''), {
            aiProvider: 'gemini',
            aiModel: 'gemini-4-hydrogen',
        });

        const existingGemini4: CLIConfig = {
            ...existingLegacyGemini,
            aiModel: 'gemini-4-carbon',
        };
        assert.deepStrictEqual(resolveSetupAIConfig(existingGemini4, '', ''), {
            aiProvider: 'gemini',
            aiModel: 'gemini-4-carbon',
        });

        assert.deepStrictEqual(resolveSetupAIConfig(existingGemini4, '', '', 'gemini-2.0-flash-lite'), {
            aiProvider: 'gemini',
            aiModel: 'gemini-3.5-flash-lite',
        });
    });
});
