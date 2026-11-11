import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { loadConfig, saveConfig } from './config.mjs';

let dir;
let file;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'tunnet-config-')); file = join(dir, 'config.json'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('loadConfig', () => {
  test('file missing: configurazione vuota, nessun notice', () => {
    const { config, warning } = loadConfig(file);
    assert.deepEqual(config, { connections: [], autoStart: true, code: '' });
    assert.equal(warning, null);
  });

  test('file valido: legge connessioni, avvio automatico e codice', () => {
    const saved = { connections: [{ id: 'a', name: 'X', server: 'http://s', user: 'u', password: 'p', enabled: true }], autoStart: false, code: 'ABCD2345' };
    writeFileSync(file, JSON.stringify(saved));
    const { config, warning } = loadConfig(file);
    assert.deepEqual(config, saved);
    assert.equal(warning, null);
  });

  test('file corrotto: copia di backup intatta, avviso, il file originale non viene toccato', () => {
    writeFileSync(file, '{"connections": [ {"id": "a"');
    const { config, warning } = loadConfig(file);
    assert.deepEqual(config.connections, []);
    assert.equal(warning.kind, 'corrupt');
    assert.ok(existsSync(warning.backup));
    assert.equal(readFileSync(warning.backup, 'utf8'), '{"connections": [ {"id": "a"');
    assert.equal(readFileSync(file, 'utf8'), '{"connections": [ {"id": "a"');
  });

  test('JSON valido ma non un oggetto: trattato come corrotto', () => {
    writeFileSync(file, '[1,2,3]');
    assert.equal(loadConfig(file).warning?.kind, 'corrupt');
  });

  test('connections non e\' un array: si ignora senza perdere il resto', () => {
    writeFileSync(file, JSON.stringify({ connections: 'boh', code: 'ABCD2345', autoStart: false }));
    const { config } = loadConfig(file);
    assert.deepEqual(config.connections, []);
    assert.equal(config.code, 'ABCD2345');
  });

  test('chiavi italiane delle versioni precedenti: lette e riscritte in inglese', () => {
    writeFileSync(file, JSON.stringify({ connessioni: [{ id: 'a', nome: 'X', server: 'http://s', utente: 'u', password: 'p', acceso: true }], avvioAuto: false, codice: 'ABCD2345' }));
    const { config } = loadConfig(file);
    assert.deepEqual(config, { connections: [{ id: 'a', name: 'X', server: 'http://s', user: 'u', password: 'p', enabled: true }], autoStart: false, code: 'ABCD2345' });
    saveConfig(file, config);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['connections', 'autoStart', 'code']);
  });

  test('versione 0.1 (connecting unica a campi piatti): migrata', () => {
    writeFileSync(file, JSON.stringify({ server: 'http://s', utente: 'u', password: 'p', acceso: false }));
    const { config } = loadConfig(file);
    assert.equal(config.connections.length, 1);
    assert.match(config.connections[0].id, /^[0-9a-f-]{36}$/);
    assert.deepEqual({ ...config.connections[0], id: undefined }, { id: undefined, name: 'Server', server: 'http://s', user: 'u', password: 'p', enabled: false });
  });
});

describe('saveConfig', () => {
  test('scrive solo i campi noti, con permessi 0600', { skip: process.platform === 'win32' }, () => {
    saveConfig(file, { connections: [], autoStart: true, code: 'ABCD2345', extra: 'no' });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { connections: [], autoStart: true, code: 'ABCD2345' });
    assert.equal(statSync(file).mode & 0o777, 0o600);
  });

  test('scrittura atomica: nessun file temporaneo, il vecchio contenuto resta se la scrittura fallisce', () => {
    saveConfig(file, { connections: [], autoStart: true, code: 'AAAA1111' });
    assert.throws(() => saveConfig(join(dir, 'manca', 'config.json'), { connections: [], autoStart: true, code: 'x' }));
    saveConfig(file, { connections: [], autoStart: true, code: 'BBBB2222' });
    assert.deepEqual(readdirSync(dir), ['config.json']);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).code, 'BBBB2222');
  });
});
