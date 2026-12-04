/**
 * ============================================================================
 * STATE.JS — ESTADO DO JOGO, PERSISTÊNCIA, SANITIZAÇÃO E SYNC COM A NUVEM
 * ============================================================================
 */
import { GameConfig } from './config.js';
import { Generators } from './generators.js';
import { WorldSystems } from './systems.js';
import { ABYSS_SPECIES } from './abyss.js';
import { SafeMath, cleanText } from './utils.js';
import { CloudSync } from './supabase.js';
import { detectDrift } from './sync.js';
import { Nemesis } from './nemesis.js';
import { Hall } from './hall.js';
import { Arena } from './arena.js';

const DEVICE_KEY = 'noctis_dominion_device_v1';
const SLOTS = ['weapon', 'armor', 'relic'];
const FOLLOWER_RARITIES = ['common', 'uncommon', 'rare', 'epic'];
const RUNE_IDS = new Set(GameConfig.runeCatalog.map(r => r.id));

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const randId = () => Math.random().toString(36).slice(2, 9);
const safeUid = (v, prefix) => {
  const c = String(v ?? '').replace(/[^\w-]/g, '').slice(0, 60);
  return c || `${prefix}_${Date.now()}_${randId()}`;
};
const finiteOr = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** Reconstrói um item a partir de lista branca de campos. Retorna null se inválido. */
export function sanitizeItem(raw) {
  if (!isObj(raw)) return null;

  if (raw.type === 'consumable') {
    const tpl = GameConfig.consumables.find(c => c.id === raw.id);
    return tpl ? { ...tpl, price: SafeMath.int(raw.price ?? tpl.price, tpl.price, tpl.price * 20), uid: safeUid(raw.uid, 'inv') } : null;
  }
  if (raw.type !== 'equipment' || !SLOTS.includes(raw.slot)) return null;

  const rarityId = GameConfig.rarities[raw.rarity] ? raw.rarity : 'common';
  const rc = GameConfig.rarities[rarityId];
  const st = isObj(raw.stats) ? raw.stats : {};
  const level = SafeMath.int(raw.level, 1, 100000);
  const runes = Array.isArray(raw.runes)
    ? raw.runes.filter(id => RUNE_IDS.has(id)).slice(0, rc.runeSlots + 1)
    : [];

  const item = {
    uid: safeUid(raw.uid, 'eq'),
    type: 'equipment',
    slot: raw.slot,
    name: cleanText(raw.name, 48, 'Relíquia Sem Nome'),
    iconKey: `items.${raw.slot}`,
    rarity: rarityId,
    rarityName: rc.name,
    level,
    upgradeLevel: SafeMath.int(raw.upgradeLevel, 0, GameConfig.curves.maxUpgradeLevel),
    temper: SafeMath.int(raw.temper, 0, GameConfig.curves.temperCosts.length),
    runes,
    stats: {
      strength: SafeMath.int(st.strength, 0, 1e9),
      defense:  SafeMath.int(st.defense, 0, 1e9),
      agility:  SafeMath.int(st.agility, 0, 1e9),
      vitality: SafeMath.int(st.vitality, 0, 1e9)
    },
    price: 0
  };
  item.price = SafeMath.int(raw.price, 0, 1e12) || WorldSystems.getItemOriginalPrice(item);
  return item;
}

export function sanitizeFollower(raw) {
  if (!isObj(raw)) return null;
  const cls = GameConfig.followerClasses[raw.classId];
  if (!cls) return null;
  return {
    uid: safeUid(raw.uid, 'fol'),
    name: cleanText(raw.name, 40, 'Neófito'),
    classId: cls.id,
    className: cls.name,
    iconKey: cls.iconKey,
    rarity: FOLLOWER_RARITIES.includes(raw.rarity) ? raw.rarity : 'common',
    level: SafeMath.int(raw.level, 1, 100000),
    basePower: SafeMath.int(raw.basePower, 1, 1e9),
    onExpedition: Boolean(raw.onExpedition),
    injuredUntil: Math.max(0, finiteOr(raw.injuredUntil, 0))
  };
}

export const StateManager = {
  state: null,
  lastCloudSyncAt: null,
  lastPushAt: 0,
  cloudDirty: false,
  cloudPaused: false,
  cloudError: null,
  /** Chamado quando o guard detecta que a nuvem mudou por outro aparelho/conta. */
  onCloudConflict: null,
  _cloudTimer: null,
  _pushing: false,
  _memDeviceId: null,

  // ------------------------------------------------------------ identidade do aparelho
  getDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id) {
        id = `dev_${Date.now().toString(36)}_${randId()}`;
        localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch {
      if (!this._memDeviceId) this._memDeviceId = `dev_${Date.now().toString(36)}_${randId()}`;
      return this._memDeviceId;
    }
  },

  // ------------------------------------------------------------ estado inicial
  createDefaultState(name = 'Iniciado', faction = 'vampire') {
    const now = Date.now();
    return {
      version: GameConfig.saveVersion,
      created: true,
      updatedAt: now,
      name: cleanText(name, 18, 'Iniciado'),
      faction: GameConfig.factions[faction] ? faction : 'vampire',
      level: 1,
      xp: 0,
      gold: 120,
      currentHp: 182,
      currentEnergy: GameConfig.curves.energyBaseMax,
      lastTickTime: now,
      lastBossAttempt: 0,
      bossesDefeated: 0,

      stats: { strength: 5, defense: 5, agility: 5, vitality: 5 },
      equipment: { weapon: null, armor: null, relic: null },
      inventory: [],
      runes: [],
      shopStock: Generators.generateShopStock(1),

      materials: { scrap: 15, lunarShards: 0 },
      hideout: { crypt: 0, altar: 0, bastion: 0 },
      followers: [],
      expedition: null,

      abyss: { floor: 1, maxFloor: 1 },
      bestiary: {},
      quests: Generators.generateQuests(1),

      activity: { type: 'idle', startTime: 0, durationSec: 0 },

      prestige: {
        count: 0,
        essence: 0,
        upgrades: { bloodPotency: 0, darkAvarice: 0, eternalWisdom: 0, shadowMastery: 0, clanExpansion: 0 }
      },

      challenges: { active: null, completed: {} },

      nemesis: null,
      arena: Arena.createDefault(),
      hall: [],
      potionFatigue: { windowStart: 0, count: 0 },
      lifeStartedAt: now,

      lifetime: {
        nemesisSlain: 0,
        arenaWins: 0,
        totalKills: 0,
        totalGoldEarned: 120,
        maxAbyssFloor: 0,
        expeditionsCompleted: 0,
        critsLanded: 0
      },

      flags: { achTiers: null },

      // Vínculo com a nuvem (Supabase)
      cloudOwnerId: null,
      cloudSyncedAt: 0,
      lastDeviceId: null
    };
  },

  // ------------------------------------------------------------ persistência local
  load() {
    const keys = [GameConfig.storageKey, ...GameConfig.legacyKeys];
    for (const key of keys) {
      let raw = null;
      try { raw = localStorage.getItem(key); } catch { raw = null; }
      if (!raw) continue;
      try {
        this.state = this.migrateAndSanitize(JSON.parse(raw));
        this.persist(); // não altera updatedAt: abrir o app não deve parecer "progresso novo"
        return true;
      } catch (e) {
        console.warn('Falha ao ler save:', key, e);
        // Guarda uma cópia do save ilegível em vez de perdê-lo silenciosamente.
        try { localStorage.setItem(`${key}_corrompido_${Date.now()}`, raw); } catch { /* sem espaço */ }
      }
    }
    this.state = this.createDefaultState();
    this.state.created = false;
    return false;
  },

  persist() {
    if (!this.state) return false;
    try {
      localStorage.setItem(GameConfig.storageKey, JSON.stringify(this.state));
      return true;
    } catch (e) {
      console.warn('Falha ao salvar no localStorage:', e);
      return false;
    }
  },

  save(syncCloud = true) {
    if (!this.state) return;
    this.state.updatedAt = Date.now();
    this.state.lastDeviceId = this.getDeviceId();
    this.persist();
    if (syncCloud && CloudSync.user && this.state.created) {
      this.scheduleCloudSync();
    }
  },

  // ------------------------------------------------------------ sync com a nuvem
  /** Throttle (não debounce): no máximo um push por cloudSyncMinIntervalMs. */
  scheduleCloudSync() {
    if (this.cloudPaused || !CloudSync.user || !this.state?.created) return;
    this.cloudDirty = true;
    if (this._cloudTimer) return;
    const minGap = GameConfig.curves.cloudSyncMinIntervalMs;
    const wait = Math.max(4000, this.lastPushAt + minGap - Date.now());
    this._cloudTimer = setTimeout(() => {
      this._cloudTimer = null;
      this.flushCloud();
    }, wait);
  },

  /** Envia o save se houver mudanças. `force` ignora o intervalo mínimo (ex.: ao sair da aba). */
  async flushCloud({ force = false } = {}) {
    if (this._pushing || this.cloudPaused || !this.cloudDirty) return false;
    if (!CloudSync.user || !CloudSync.isReady() || !this.state?.created) return false;
    if (!force && Date.now() - this.lastPushAt < GameConfig.curves.cloudSyncMinIntervalMs) {
      this.scheduleCloudSync();
      return false;
    }
    this._pushing = true;
    try {
      // Guard: nunca sobrescrever uma nuvem que mudou por outro aparelho/conta.
      const meta = await CloudSync.pullMeta();
      const drift = detectDrift({
        state: this.state, userId: CloudSync.user.id, deviceId: this.getDeviceId(), meta
      });
      if (drift) {
        this.cloudPaused = true;
        this.cloudDirty = false;
        if (this.onCloudConflict) this.onCloudConflict();
        return false;
      }
      this.state.lastDeviceId = this.getDeviceId();
      const pushedAt = this.state.updatedAt;
      const ts = await CloudSync.pushSave(this.state);
      this.markSynced(pushedAt, CloudSync.user.id, ts);
      this.cloudDirty = false;
      this.cloudError = null;
      return true;
    } catch (e) {
      this.cloudError = e?.message || String(e);
      console.warn('Auto-sync Supabase falhou:', this.cloudError);
      return false;
    } finally {
      this._pushing = false;
    }
  },

  /** Envio explícito (o jogador escolheu "manter local"): ignora o guard de deriva. */
  async forcePush() {
    if (!CloudSync.user || !this.state?.created) return null;
    this.state.lastDeviceId = this.getDeviceId();
    const pushedAt = this.state.updatedAt;
    const ts = await CloudSync.pushSave(this.state);
    this.markSynced(pushedAt, CloudSync.user.id, ts);
    this.cloudDirty = false;
    this.cloudPaused = false;
    this.cloudError = null;
    return ts;
  },

  markSynced(syncedLocalUpdatedAt, userId, remoteTs) {
    this.lastPushAt = Date.now();
    this.lastCloudSyncAt = remoteTs || new Date().toISOString();
    if (this.state) {
      this.state.cloudOwnerId = userId;
      this.state.cloudSyncedAt = syncedLocalUpdatedAt;
      this.persist();
    }
  },

  /** Substitui o save local pelo da nuvem (já escolhido pelo usuário). */
  applyRemote(remote, userId) {
    const next = this.migrateAndSanitize(remote.save_data);
    next.cloudOwnerId = userId;
    next.cloudSyncedAt = next.updatedAt;
    this.state = next;
    this.lastCloudSyncAt = remote.updated_at || new Date().toISOString();
    this.lastPushAt = Date.now();
    this.cloudDirty = false;
    this.cloudPaused = false;
    this.persist();
  },

  // ------------------------------------------------------------ migração + sanitização
  /**
   * Reconstrói o estado inteiro por lista branca de campos e tipos. Nada vindo de um save
   * importado ou da nuvem é confiado como está (evita XSS por nomes e estados impossíveis).
   */
  migrateAndSanitize(raw) {
    const src = isObj(raw) ? raw : {};
    const now = Date.now();
    const nowSec = Math.floor(now / 1000);
    const base = this.createDefaultState(src.name, src.faction);
    const level = SafeMath.int(src.level, 1, 100000);
    const cfg = GameConfig;

    // equipamento: cada slot só aceita item do próprio tipo; o resto vai para a bolsa
    const inventory = (Array.isArray(src.inventory) ? src.inventory : [])
      .slice(0, cfg.curves.importInventoryCap).map(sanitizeItem).filter(Boolean);
    const equipment = { weapon: null, armor: null, relic: null };
    const eqSrc = isObj(src.equipment) ? src.equipment : {};
    for (const slot of SLOTS) {
      const item = sanitizeItem(eqSrc[slot]);
      if (!item || item.type !== 'equipment') continue;
      if (item.slot === slot) equipment[slot] = item;
      else inventory.push(item);
    }

    const followers = (Array.isArray(src.followers) ? src.followers : [])
      .slice(0, 40).map(sanitizeFollower).filter(Boolean);
    const followerIds = new Set(followers.map(f => f.uid));

    // expedição só vale se região, tempos e esquadrão forem consistentes
    let expedition = null;
    if (isObj(src.expedition) && cfg.expeditionRegions.some(r => r.id === src.expedition.regionId)) {
      const squadUids = (Array.isArray(src.expedition.squadUids) ? src.expedition.squadUids : [])
        .map(u => safeUid(u, 'x')).filter(u => followerIds.has(u)).slice(0, cfg.curves.maxSquadSize);
      if (squadUids.length > 0) {
        const durationSec = SafeMath.int(src.expedition.durationSec, 60, 7 * 86400);
        expedition = {
          regionId: src.expedition.regionId,
          squadUids,
          startTime: Math.min(now, finiteOr(src.expedition.startTime, now)),
          durationSec,
          baseDurationSec: SafeMath.int(src.expedition.baseDurationSec || durationSec, 60, 7 * 86400)
        };
      }
    }
    followers.forEach(f => { f.onExpedition = Boolean(expedition && expedition.squadUids.includes(f.uid)); });

    // runas soltas: reconstruídas do catálogo
    const runes = (Array.isArray(src.runes) ? src.runes : [])
      .slice(0, 200).map(r => (isObj(r) && RUNE_IDS.has(r.id) ? WorldSystems.createRune(r.id) : null)).filter(Boolean);

    // missões: exatamente uma de cada tipo, com textos vindos do gerador
    const templates = Generators.generateQuests(level);
    const rawQuests = Array.isArray(src.quests) ? src.quests : [];
    const quests = templates.map(tpl => {
      const q = rawQuests.find(x => isObj(x) && x.type === tpl.type);
      if (!q) return tpl;
      return {
        ...tpl,
        progress: SafeMath.int(q.progress, 0, 1e9),
        target: SafeMath.int(q.target, 1, 1e9) || tpl.target,
        rewardGold: SafeMath.int(q.rewardGold, 0, 1e12),
        rewardXp: SafeMath.int(q.rewardXp, 0, 1e12)
      };
    });

    const shopSrc = Array.isArray(src.shopStock) ? src.shopStock.slice(0, 16).map(sanitizeItem).filter(Boolean) : [];
    const shopStock = shopSrc.length ? shopSrc : Generators.generateShopStock(level);

    const bestiary = {};
    ABYSS_SPECIES.forEach(sp => { bestiary[sp.id] = SafeMath.int(src.bestiary?.[sp.id], 0, 1e12); });

    const prestigeUpgrades = {};
    Object.values(cfg.prestige.upgrades).forEach(u => {
      prestigeUpgrades[u.id] = SafeMath.int(src.prestige?.upgrades?.[u.id], 0, u.maxLevel);
    });

    const completed = {};
    Object.keys(cfg.prestige.challenges).forEach(id => { if (src.challenges?.completed?.[id]) completed[id] = true; });
    const activeChallenge = cfg.prestige.challenges[src.challenges?.active] ? src.challenges.active : null;

    const hideout = {};
    Object.values(cfg.hideoutBuildings).forEach(b => {
      hideout[b.id] = SafeMath.int(src.hideout?.[b.id], 0, b.maxLevel);
    });

    const maxFloor = SafeMath.int(src.abyss?.maxFloor, 1, 1000000);
    const floor = SafeMath.clamp(SafeMath.int(src.abyss?.floor, 1, 1000000), 1, maxFloor);

    const activityType = src.activity?.type === 'working' ? 'working' : 'idle';
    const activity = activityType === 'working' && finiteOr(src.activity?.startTime, 0) > 0
      ? { type: 'working', startTime: Math.min(now, finiteOr(src.activity.startTime, now)), durationSec: SafeMath.int(src.activity.durationSec, 0, 7 * 86400) }
      : { type: 'idle', startTime: 0, durationSec: 0 };

    const lt = isObj(src.lifetime) ? src.lifetime : {};
    const achTiers = isObj(src.flags?.achTiers)
      ? Object.fromEntries(cfg.achievements.map(a => [a.id, SafeMath.int(src.flags.achTiers[a.id], 0, 4)]))
      : null;

    return {
      version: cfg.saveVersion,
      created: src.created !== undefined ? Boolean(src.created) : true,
      updatedAt: finiteOr(src.updatedAt, now),
      name: base.name,
      faction: base.faction,
      level,
      xp: SafeMath.int(src.xp, 0, 1e15),
      gold: SafeMath.clamp(src.gold, 0, 1e15),
      currentHp: SafeMath.clamp(src.currentHp ?? base.currentHp, 1, 1e12),
      currentEnergy: SafeMath.clamp(src.currentEnergy ?? cfg.curves.energyBaseMax, 0, 1e6),
      lastTickTime: Math.min(now, finiteOr(src.lastTickTime, now)),
      lastBossAttempt: Math.min(nowSec, SafeMath.int(src.lastBossAttempt, 0, 1e12)),
      bossesDefeated: SafeMath.int(src.bossesDefeated, 0, 1e9),

      stats: {
        strength: SafeMath.int(src.stats?.strength ?? 5, 1, 1e6),
        defense:  SafeMath.int(src.stats?.defense ?? 5, 1, 1e6),
        agility:  SafeMath.int(src.stats?.agility ?? 5, 1, 1e6),
        vitality: SafeMath.int(src.stats?.vitality ?? 5, 1, 1e6)
      },
      equipment,
      inventory,
      runes,
      shopStock,

      materials: {
        scrap: SafeMath.int(src.materials?.scrap ?? 0, 0, 1e12),
        lunarShards: SafeMath.int(src.materials?.lunarShards ?? 0, 0, 1e12)
      },
      hideout,
      followers,
      expedition,

      abyss: { floor, maxFloor },
      bestiary,
      quests,
      activity,

      prestige: {
        count: SafeMath.int(src.prestige?.count, 0, 1e9),
        essence: SafeMath.int(src.prestige?.essence, 0, 1e12),
        upgrades: prestigeUpgrades
      },
      challenges: { active: activeChallenge, completed },

      potionFatigue: {
        windowStart: Math.min(now, SafeMath.int(src.potionFatigue?.windowStart, 0, 1e15)),
        count: SafeMath.int(src.potionFatigue?.count, 0, 50)
      },
      nemesis: Nemesis.sanitize(src.nemesis),
      arena: Arena.sanitize(src.arena, now),
      hall: Hall.sanitize(src.hall),
      lifeStartedAt: Math.min(now, SafeMath.int(src.lifeStartedAt || now, 0, 1e15)),

      lifetime: {
        nemesisSlain: SafeMath.int(lt.nemesisSlain, 0, 1e9),
        arenaWins: SafeMath.int(lt.arenaWins, 0, 1e9),
        totalKills: SafeMath.int(lt.totalKills, 0, 1e15),
        totalGoldEarned: SafeMath.clamp(lt.totalGoldEarned ?? 0, 0, 1e18),
        maxAbyssFloor: SafeMath.int(lt.maxAbyssFloor, 0, 1e9),
        expeditionsCompleted: SafeMath.int(lt.expeditionsCompleted, 0, 1e9),
        critsLanded: SafeMath.int(lt.critsLanded, 0, 1e15)
      },

      flags: { achTiers },

      cloudOwnerId: typeof src.cloudOwnerId === 'string' ? cleanText(src.cloudOwnerId, 64) || null : null,
      cloudSyncedAt: Math.max(0, finiteOr(src.cloudSyncedAt, 0)),
      lastDeviceId: typeof src.lastDeviceId === 'string' ? cleanText(src.lastDeviceId, 64) || null : null
    };
  },

  // ------------------------------------------------------------ backup manual
  exportBase64() {
    this.persist();
    const bytes = new TextEncoder().encode(JSON.stringify(this.state));
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  },

  importBase64(b64String) {
    const clean = String(b64String || '').trim();
    if (!clean) throw new Error('Código de save vazio.');
    if (clean.length > 3_000_000) throw new Error('Código de save grande demais.');
    let parsed;
    try {
      const bin = atob(clean);
      const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      try { parsed = JSON.parse(clean); } catch { throw new Error('Código de save ilegível.'); }
    }
    if (!isObj(parsed) || !isObj(parsed.stats)) {
      throw new Error('Formato de save inválido.');
    }
    const next = this.migrateAndSanitize(parsed);
    // Save importado não pertence a nenhuma conta até ser sincronizado de propósito.
    next.cloudOwnerId = null;
    next.cloudSyncedAt = 0;
    this.state = next;
    this.cloudPaused = false;
    this.save();
  },

  resetAll() {
    clearTimeout(this._cloudTimer);
    this._cloudTimer = null;
    this.cloudPaused = true; // nada de empurrar o estado em branco para a nuvem
    this.cloudDirty = false;
    [GameConfig.storageKey, ...GameConfig.legacyKeys].forEach(k => {
      try { localStorage.removeItem(k); } catch { /* ignora */ }
    });
    this.state = this.createDefaultState();
    this.state.created = false;
  }
};
