import { randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const emptyConfig = () => ({ connections: [], autoStart: true, code: '' });

// Installations written by earlier versions use Italian keys: read them and write English ones from now on.
const LEGACY_KEYS = { connessioni: 'connections', avvioAuto: 'autoStart', codice: 'code' };
const LEGACY_CONNECTION_KEYS = { nome: 'name', utente: 'user', acceso: 'enabled' };
const renameKeys = (obj, map) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [map[k] ?? k, v]));

/**
 * Legge la configurazione. File assente: configurazione vuota. File illeggibile o corrotto: se ne salva una copia
 * accanto all'originale (mai sovrascritta) e si riparte da zero con un `warning` da mostrare all'utente.
 */
export function loadConfig(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { config: emptyConfig(), warning: null };
    return { config: emptyConfig(), warning: { kind: 'corrupt', backup: backupOf(file), detail: e.message } };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
  } catch (e) {
    return { config: emptyConfig(), warning: { kind: 'corrupt', backup: backupOf(file), detail: e.message } };
  }
  const config = { ...emptyConfig(), ...renameKeys(parsed, LEGACY_KEYS) };
  config.connections = Array.isArray(config.connections)
    ? config.connections.map((c) => renameKeys(c, LEGACY_CONNECTION_KEYS))
    : [];
  // Version 0.1: a single connection in flat fields.
  if (parsed.server && parsed.utente && !parsed.connessioni) {
    config.connections = [{ id: randomUUID(), name: 'Server', server: parsed.server, user: parsed.utente, password: parsed.password, enabled: parsed.acceso !== false }];
  }
  return { config, warning: null };
}

function backupOf(file) {
  const backup = `${file}.corrupt-${Date.now()}`;
  try { copyFileSync(file, backup); return backup; } catch { return null; }
}

/** Scrittura atomica: file temporaneo nella stessa cartella e rename, cosi' un crash non lascia un file a meta'. */
export function saveConfig(file, config) {
  const tmp = `${file}.tmp`;
  const data = JSON.stringify({ connections: config.connections, autoStart: config.autoStart, code: config.code });
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
