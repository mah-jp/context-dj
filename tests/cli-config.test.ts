import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    CLIConfig,
    getConfigDir,
    getConfigPath,
    isConfigured,
    loadConfig,
    saveConfig,
} from '../src/cli/config';
import { DEFAULT_MODELS } from '../src/lib/constants';

function withIsolatedConfigEnv<T>(
    setupEnv: { CONTEXT_DJ_CONFIG?: string; XDG_CONFIG_HOME?: string },
    fn: () => T
): T {
    const prevContextDjConfig = process.env.CONTEXT_DJ_CONFIG;
    const prevXdgConfigHome = process.env.XDG_CONFIG_HOME;

    if (setupEnv.CONTEXT_DJ_CONFIG === undefined) {
        delete process.env.CONTEXT_DJ_CONFIG;
    } else {
        process.env.CONTEXT_DJ_CONFIG = setupEnv.CONTEXT_DJ_CONFIG;
    }

    if (setupEnv.XDG_CONFIG_HOME === undefined) {
        delete process.env.XDG_CONFIG_HOME;
    } else {
        process.env.XDG_CONFIG_HOME = setupEnv.XDG_CONFIG_HOME;
    }

    try {
        return fn();
    } finally {
        if (prevContextDjConfig === undefined) {
            delete process.env.CONTEXT_DJ_CONFIG;
        } else {
            process.env.CONTEXT_DJ_CONFIG = prevContextDjConfig;
        }
        if (prevXdgConfigHome === undefined) {
            delete process.env.XDG_CONFIG_HOME;
        } else {
            process.env.XDG_CONFIG_HOME = prevXdgConfigHome;
        }
    }
}

describe('CLI config', () => {
    it('resolves getConfigDir and getConfigPath using CONTEXT_DJ_CONFIG and XDG_CONFIG_HOME', () => {
        withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: undefined, XDG_CONFIG_HOME: '/tmp/custom-xdg' }, () => {
            assert.strictEqual(getConfigDir(), path.join('/tmp/custom-xdg', 'context-dj'));
            assert.strictEqual(getConfigPath(), path.join('/tmp/custom-xdg', 'context-dj', 'config.json'));
        });

        withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: '/tmp/override/my-dj.json', XDG_CONFIG_HOME: '/tmp/ignored' }, () => {
            assert.strictEqual(getConfigPath(), '/tmp/override/my-dj.json');
        });

        withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: undefined, XDG_CONFIG_HOME: undefined }, () => {
            assert.strictEqual(getConfigDir(), path.join(os.homedir(), '.config', 'context-dj'));
        });
    });

    it('returns null when config file is missing or corrupted JSON', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-dj-cfg-'));
        const missingPath = path.join(tmpDir, 'nonexistent.json');
        const brokenPath = path.join(tmpDir, 'broken.json');
        fs.writeFileSync(brokenPath, '{not valid json', 'utf-8');

        try {
            withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: missingPath }, () => {
                assert.strictEqual(loadConfig(), null);
            });

            withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: brokenPath }, () => {
                const origErr = console.error;
                console.error = () => {};
                try {
                    assert.strictEqual(loadConfig(), null);
                } finally {
                    console.error = origErr;
                }
            });
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('auto-migrates legacy Gemini models on loadConfig and preserves OpenAI / custom models', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-dj-cfg-migrate-'));
        const cfgPath = path.join(tmpDir, 'config.json');

        try {
            fs.writeFileSync(
                cfgPath,
                JSON.stringify({
                    spotifyClientId: 'cid-1',
                    spotifyRefreshToken: 'rt-1',
                    aiProvider: 'gemini',
                    aiApiKey: 'AIza-key',
                    aiModel: 'gemini-2.5-flash',
                }),
                'utf-8'
            );

            withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: cfgPath }, () => {
                const loaded = loadConfig();
                assert.strictEqual(loaded?.aiProvider, 'gemini');
                assert.strictEqual(loaded?.aiModel, 'gemini-4-hydrogen');
            });

            fs.writeFileSync(
                cfgPath,
                JSON.stringify({
                    aiProvider: 'gemini',
                    aiApiKey: 'AIza-key',
                    aiModel: 'gemini-2.0-flash-lite',
                }),
                'utf-8'
            );
            withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: cfgPath }, () => {
                assert.strictEqual(loadConfig()?.aiModel, 'gemini-3.5-flash-lite');
            });

            fs.writeFileSync(
                cfgPath,
                JSON.stringify({
                    aiProvider: 'openai',
                    aiApiKey: 'sk-key',
                }),
                'utf-8'
            );
            withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: cfgPath }, () => {
                assert.strictEqual(loadConfig()?.aiModel, DEFAULT_MODELS.OPENAI);
            });
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('creates nested directories on saveConfig, merges updates, and migrates Gemini models', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-dj-cfg-save-'));
        const nestedPath = path.join(tmpDir, 'nested', 'dir', 'config.json');

        try {
            withIsolatedConfigEnv({ CONTEXT_DJ_CONFIG: nestedPath }, () => {
                const first = saveConfig({
                    spotifyClientId: 'cid-initial',
                    spotifyRefreshToken: 'rt-initial',
                    aiProvider: 'gemini',
                    aiApiKey: 'AIza-1',
                    aiModel: 'gemini-flash-latest',
                });
                assert.strictEqual(first.aiModel, 'gemini-4-hydrogen');
                assert.strictEqual(fs.existsSync(nestedPath), true);

                const second = saveConfig({
                    aiModel: 'gemini-4-carbon',
                    personalContext: 'Late night acoustic jazz',
                });
                assert.strictEqual(second.spotifyClientId, 'cid-initial');
                assert.strictEqual(second.aiModel, 'gemini-4-carbon');
                assert.strictEqual(second.personalContext, 'Late night acoustic jazz');
            });
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('validates isConfigured boundaries for missing or whitespace-only credentials', () => {
        assert.strictEqual(isConfigured(null), false);
        assert.strictEqual(
            isConfigured({
                spotifyClientId: 'cid',
                spotifyRefreshToken: '',
                aiProvider: 'gemini',
                aiApiKey: 'key',
            } as CLIConfig),
            false
        );
        assert.strictEqual(
            isConfigured({
                spotifyClientId: 'cid',
                spotifyRefreshToken: 'rt',
                aiProvider: 'gemini',
                aiApiKey: '   ',
            }),
            false
        );
        assert.strictEqual(
            isConfigured({
                spotifyClientId: 'cid',
                spotifyRefreshToken: 'rt',
                aiProvider: 'gemini',
                aiApiKey: 'AIza-valid',
            }),
            true
        );
    });
});
