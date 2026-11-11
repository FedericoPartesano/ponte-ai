import { randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

// Le chiavi del file su disco restano quelle delle versioni precedenti (compatibilita' con le installazioni esistenti).
const emptyConfig = () => ({ connessioni: [], avvioAuto: true, codice: '' });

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
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('non e\' un oggetto');
  } catch (e) {
    return { config: emptyConfig(), warning: { kind: 'corrupt', backup: backupOf(file), detail: e.message } };
  }
  const config = { ...emptyConfig(), ...parsed };
  if (!Array.isArray(config.connessioni)) config.connessioni = [];
  // Versione 0.1: una sola connessione nei campi piatti.
  if (parsed.server && parsed.utente && !parsed.connessioni) {
    config.connessioni = [{ id: randomUUID(), nome: 'Server', server: parsed.server, utente: parsed.utente, password: parsed.password, acceso: parsed.acceso !== false }];
  }
  return { config, warning: null };
}

function backupOf(file) {
  const backup = `${file}.corrotto-${Date.now()}`;
  try { copyFileSync(file, backup); return backup; } catch { return null; }
}

/** Scrittura atomica: file temporaneo nella stessa cartella e rename, cosi' un crash non lascia un file a meta'. */
export function saveConfig(file, config) {
  const tmp = `${file}.tmp`;
  const data = JSON.stringify({ connessioni: config.connessioni, avvioAuto: config.avvioAuto, codice: config.codice });
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
