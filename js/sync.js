/**
 * ============================================================================
 * SYNC.JS — POLÍTICA DE RECONCILIAÇÃO ENTRE SAVE LOCAL E NUVEM (LÓGICA PURA)
 * ============================================================================
 * Sem DOM e sem rede: facilmente testável. Regras:
 *  - Nunca sobrescrever silenciosamente um save que o aparelho não conhece.
 *  - Detectar "deriva": a nuvem mudou por outro aparelho/conta desde a última sincronização.
 */

export function summarizeSave(raw) {
  const s = raw || {};
  const level = Number(s.level) || 1;
  const prestige = Number(s.prestige?.count) || 0;
  const maxFloor = Number(s.abyss?.maxFloor) || 1;
  const kills = Number(s.lifetime?.totalKills) || 0;
  return {
    name: String(s.name || 'Iniciado').slice(0, 18),
    faction: s.faction || 'vampire',
    level,
    prestige,
    clearedFloors: Math.max(0, maxFloor - 1),
    kills,
    updatedAt: Number(s.updatedAt) || 0,
    deviceId: s.lastDeviceId || null,
    ownerId: s.cloudOwnerId || null,
    score: prestige * 1000 + level * 10 + maxFloor + Math.floor(kills / 10)
  };
}

/**
 * meta: { updatedAt, deviceId } do registro na nuvem (ou null se não existe).
 * Há deriva se o dono local não é esta conta, ou se OUTRO aparelho gravou depois da nossa última sincronização.
 */
export function detectDrift({ state, userId, deviceId, meta }) {
  if (!meta) return false;
  if ((state.cloudOwnerId || null) !== userId) return true;
  if (meta.deviceId && meta.deviceId !== deviceId && (Number(meta.updatedAt) || 0) > (Number(state.cloudSyncedAt) || 0)) return true;
  return false;
}

/**
 * Decide o que fazer ao reconciliar.
 * Retorna { action: 'none' | 'push-local' | 'load-remote' | 'ask', recommended?, reason?, L?, R? }
 */
export function decideSync({ local, remote, userId, deviceId }) {
  if (!remote) return { action: local?.created ? 'push-local' : 'none' };
  if (!local?.created) return { action: 'load-remote', reason: 'no-local' };

  const meta = { updatedAt: Number(remote.updatedAt) || 0, deviceId: remote.lastDeviceId || null };
  if (!detectDrift({ state: local, userId, deviceId, meta })) {
    return { action: 'push-local', reason: 'in-sync' };
  }

  const L = summarizeSave(local);
  const R = summarizeSave(remote);
  let recommended = 'cloud';
  if (L.score > R.score) recommended = 'local';
  else if (L.score === R.score && L.updatedAt > R.updatedAt) recommended = 'local';

  let reason = 'first-link';
  if (local.cloudOwnerId && local.cloudOwnerId !== userId) reason = 'other-account';
  else if (local.cloudOwnerId === userId) reason = 'other-device';

  return { action: 'ask', recommended, reason, L, R };
}

export const SYNC_REASON_TEXT = {
  'first-link':    'Este aparelho ainda não está ligado a esta conta, e já existe um herói salvo na nuvem.',
  'other-device':  'Outro aparelho salvou na nuvem depois da última sincronização daqui.',
  'other-account': 'O herói deste aparelho pertence a outra conta. Escolha qual versão manter.'
};
