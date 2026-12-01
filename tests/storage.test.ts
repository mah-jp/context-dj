import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
    getStorageItem,
    setStorageItem,
    removeStorageItem,
    getStoredJSON,
    setStoredJSON,
} from '../src/lib/storage';

describe('storage', () => {
    // Mock localStorage for Node.js environment
    const storageMock = (() => {
        let store: Record<string, string> = {};
        return {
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
    })();

    beforeEach(() => {
        storageMock.clear();
        const g = globalThis as Record<string, unknown>;
        g.window = { localStorage: storageMock };
        g.localStorage = storageMock;
    });

    describe('getStorageItem & setStorageItem', () => {
        it('returns fallback when item is not set', () => {
            assert.strictEqual(getStorageItem('non_existent', 'default_val'), 'default_val');
        });

        it('saves and retrieves items correctly', () => {
            setStorageItem('test_key', 'hello_world');
            assert.strictEqual(getStorageItem('test_key'), 'hello_world');
        });

        it('removes stored items', () => {
            setStorageItem('test_key', 'hello_world');
            removeStorageItem('test_key');
            assert.strictEqual(getStorageItem('test_key', 'fallback'), 'fallback');
        });
    });

    describe('getStoredJSON & setStoredJSON', () => {
        it('returns fallback when key does not exist', () => {
            const fallback = { a: 1 };
            assert.deepStrictEqual(getStoredJSON('json_key', fallback), fallback);
        });

        it('stores and parses JSON objects and arrays correctly', () => {
            const data = [{ id: 1, name: 'Item 1' }, { id: 2, name: 'Item 2' }];
            setStoredJSON('json_list', data);
            assert.deepStrictEqual(getStoredJSON('json_list', []), data);
        });

        it('handles corrupted JSON gracefully by returning fallback', () => {
            setStorageItem('corrupted_json', '{ bad json ...');
            assert.deepStrictEqual(getStoredJSON('corrupted_json', { safe: true }), { safe: true });
        });
    });

    describe('SSR and storage exception resilience', () => {
        it('returns fallbacks and no-ops safely when window or localStorage is undefined (SSR)', () => {
            const g = globalThis as Record<string, unknown>;
            const origWin = g.window;
            const origLS = g.localStorage;
            try {
                delete g.window;
                delete g.localStorage;

                assert.strictEqual(getStorageItem('any_key', 'ssr_fallback'), 'ssr_fallback');
                assert.doesNotThrow(() => setStorageItem('any_key', 'val'));
                assert.doesNotThrow(() => removeStorageItem('any_key'));
                assert.deepStrictEqual(getStoredJSON('any_json', { ssr: true }), { ssr: true });
                assert.doesNotThrow(() => setStoredJSON('any_json', { ssr: true }));
            } finally {
                g.window = origWin;
                g.localStorage = origLS;
            }
        });

        it('handles QuotaExceededError, throwing localStorage, and unserializable JSON without throwing', () => {
            const g = globalThis as Record<string, unknown>;
            const throwingStorage = {
                getItem: () => {
                    throw new Error('SecurityError: blocked');
                },
                setItem: () => {
                    const err = new Error('QuotaExceededError');
                    err.name = 'QuotaExceededError';
                    throw err;
                },
                removeItem: () => {
                    throw new Error('SecurityError: remove blocked');
                },
            };
            g.window = { localStorage: throwingStorage };
            g.localStorage = throwingStorage;

            assert.strictEqual(getStorageItem('k', 'safe_fallback'), 'safe_fallback');
            assert.doesNotThrow(() => setStorageItem('k', 'v'));
            assert.doesNotThrow(() => removeStorageItem('k'));
            assert.deepStrictEqual(getStoredJSON('k', [1, 2]), [1, 2]);
            assert.doesNotThrow(() => setStoredJSON('k', { ok: true }));

            // Restore working storage to test JSON.stringify failure (circular object)
            g.window = { localStorage: storageMock };
            g.localStorage = storageMock;
            const circular: Record<string, unknown> = {};
            circular.self = circular;
            assert.doesNotThrow(() => setStoredJSON('circular', circular));
        });
    });
});
