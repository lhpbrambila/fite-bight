/**
 * ============================================================================
 * SYSTEMS.JS — LUA, CLÃ, EXPEDIÇÕES, ITENS, RUNAS, BOLSA E REGRAS DO ABISMO
 * ============================================================================
 */
import { GameConfig } from './config.js';
import { SafeMath } from './utils.js';

const FOLLOWER_NAMES = [
  'Lucian', 'Vespera', 'Kael', 'Morwen', 'Draven', 'Selene', 'Orlok', 'Nyx',
  'Isolde', 'Cassian', 'Thalia', 'Mordecai', 'Ravenna', 'Silas', 'Lilith', 'Corvin',
  'Elara', 'Dorian', 'Morgana', 'Valerian', 'Sorrel', 'Ambrose', 'Nerys', 'Caligo'
];
const FOLLOWER_EPITHETS = [
  'o Silencioso', 'a Pálida', 'das Cinzas', 'do Corvo', 'Sem Sombra', 'a Insone',
  'do Véu', 'o Faminto', 'da Lua Baixa', 'Mão-de-Névoa', 'o Penitente', 'dos Sinos'
];

const pick = (arr, rng = Math.random) => arr[Math.floor(rng() * arr.length)];

export const WorldSystems = {
  // ---------------------------------------------------------------- LUA
  getMoonInfo(nowMs = Date.now()) {
    const phases = GameConfig.moonPhases;
    const phaseMs = GameConfig.curves.moonPhaseHours * 3600 * 1000;
    const slot = Math.floor(nowMs / phaseMs);
    const idx = slot % phases.length;
    const endsAt = (slot + 1) * phaseMs;
    return {
      phase: phases[idx],
      next: phases[(idx + 1) % phases.length],
      msLeft: endsAt - nowMs,
      endsAt
    };
  },

  getCurrentMoonPhase(nowMs = Date.now()) {
    return this.getMoonInfo(nowMs).phase;
  },

  // ---------------------------------------------------------------- TÔNICO DE ENERGIA
  /** Saturação em janela móvel: começa no 1º uso e dura energyPotionWindowSec. */
  getEnergyPotionStatus(state, nowMs = Date.now()) {
    const c = GameConfig.curves;
    const f = state.potionFatigue || { windowStart: 0, count: 0 };
    const winMs = c.energyPotionWindowSec * 1000;
    const active = f.windowStart > 0 && (nowMs - f.windowStart) < winMs;
    const used = active ? f.count : 0;
    const left = Math.max(0, c.energyPotionMaxPerWindow - used);
    const mult = left === 0 ? 0 : (c.energyPotionFalloff[used] ?? c.energyPotionFalloff[c.energyPotionFalloff.length - 1]);
    return { used, left, max: c.energyPotionMaxPerWindow, mult, resetsInSec: active ? Math.ceil((f.windowStart + winMs - nowMs) / 1000) : 0 };
  },

  /** Aplica um Tônico. Retorna { ok, gained, reason }. Só consome se houver efeito. */
  useEnergyPotion(state, item, maxEnergy, nowMs = Date.now()) {
    const st = this.getEnergyPotionStatus(state, nowMs);
    if (st.left === 0) return { ok: false, gained: 0, reason: 'saturated', resetsInSec: st.resetsInSec };
    const room = maxEnergy - state.currentEnergy;
    if (room < 1) return { ok: false, gained: 0, reason: 'full' };
    const gained = Math.min(room, Math.max(1, Math.round(item.amountFlat * st.mult)));
    state.currentEnergy += gained;
    const active = st.used > 0;
    state.potionFatigue = { windowStart: active ? state.potionFatigue.windowStart : nowMs, count: st.used + 1 };
    return { ok: true, gained, mult: st.mult };
  },

  // ---------------------------------------------------------------- CLÃ
  getMaxClanSlots(state) {
    const upgSlots = (state.prestige?.upgrades?.clanExpansion || 0) * GameConfig.prestige.upgrades.clanExpansion.slotsPerLevel;
    const eclipseSlot = state.challenges?.completed?.eternal_eclipse ? 1 : 0;
    return GameConfig.curves.baseClanSlots + upgSlots + eclipseSlot;
  },

  getRecruitCost(currentCount) {
    return SafeMath.int(
      GameConfig.curves.recruitBaseGold * Math.pow(GameConfig.curves.recruitGoldMult, currentCount),
      GameConfig.curves.recruitBaseGold
    );
  },

  generateFollower(playerLevel = 1, existingFollowers = [], rng = Math.random) {
    const classKeys = Object.keys(GameConfig.followerClasses);
    const classId = classKeys[Math.floor(rng() * classKeys.length)];
    const cls = GameConfig.followerClasses[classId];

    const used = new Set(existingFollowers.map(f => f.name));
    let name = '';
    for (let i = 0; i < 40; i++) {
      name = `${pick(FOLLOWER_NAMES, rng)} ${pick(FOLLOWER_EPITHETS, rng)}`;
      if (!used.has(name)) break;
    }

    const roll = rng();
    const rarity = roll < 0.55 ? 'common' : (roll < 0.85 ? 'uncommon' : (roll < 0.96 ? 'rare' : 'epic'));
    const mult = GameConfig.rarities[rarity].mult;

    return {
      uid: `fol_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      classId,
      className: cls.name,
      iconKey: cls.iconKey,
      rarity,
      level: SafeMath.int(playerLevel, 1),
      basePower: SafeMath.int((12 + playerLevel * 3) * mult, 10),
      onExpedition: false,
      injuredUntil: 0
    };
  },

  isFollowerInjured(follower, nowMs = Date.now()) {
    return (Number(follower?.injuredUntil) || 0) > nowMs;
  },

  calculateFollowerPower(follower) {
    const mult = follower.classId === 'brute' ? 1.15 : 1.0;
    return SafeMath.int(follower.basePower * mult, 5);
  },

  calculateSquadPower(followers = []) {
    return followers.reduce((sum, f) => sum + this.calculateFollowerPower(f), 0);
  },

  /** Duração real (com bônus do Batedor) e nominal (usada para calcular recompensas). */
  getExpeditionDurations(hours, squadFollowers = []) {
    const nominalSec = Math.floor(hours * 3600);
    const hasScout = squadFollowers.some(f => f.classId === 'scout');
    return { nominalSec, durationSec: Math.floor(nominalSec * (hasScout ? 0.90 : 1.0)) };
  },

  resolveExpeditionRewards(expedition, squadFollowers, state, rng = Math.random) {
    const reg = GameConfig.expeditionRegions.find(r => r.id === expedition.regionId) || GameConfig.expeditionRegions[0];
    // As recompensas seguem a duração NOMINAL: o bônus de tempo do Batedor é ganho real, não cosmético.
    const nominalSec = expedition.baseDurationSec || expedition.durationSec;
    const hoursMult = (nominalSec / 3600) / 2;
    const power = this.calculateSquadPower(squadFollowers);
    const ratio = power / Math.max(1, reg.reqPower);
    const efficiency = Math.min(2.2, Math.max(0.5, ratio));

    const bruteBonus = squadFollowers.some(f => f.classId === 'brute') ? 1.25 : 1.0;
    const occultistBonus = squadFollowers.some(f => f.classId === 'occultist') ? 1.25 : 1.0;
    const scoutBonus = squadFollowers.some(f => f.classId === 'scout') ? 0.15 : 0;

    const scrap = SafeMath.int(reg.baseScrap * hoursMult * efficiency * bruteBonus, 2);
    const lunarShards = SafeMath.int(reg.baseShards * hoursMult * efficiency * occultistBonus, 1);
    const xp = SafeMath.int((25 + state.level * 12) * hoursMult * efficiency * occultistBonus, 10);

    const moon = this.getCurrentMoonPhase();
    const runeChance = Math.min(0.95, (reg.runeChance + scoutBonus) * moon.dropMult);
    let foundRune = null;
    if (rng() < runeChance) {
      const tpl = GameConfig.runeCatalog[Math.floor(rng() * GameConfig.runeCatalog.length)];
      foundRune = this.createRune(tpl.id);
    }

    // Risco: esquadrão abaixo do poder recomendado pode deixar alguém ferido.
    let injured = null;
    if (ratio < 1 && squadFollowers.length > 0) {
      const chance = Math.min(0.6, (1 - ratio) * 0.75);
      if (rng() < chance) {
        const victim = squadFollowers[Math.floor(rng() * squadFollowers.length)];
        const sec = Math.max(600, Math.floor(GameConfig.curves.injuryBaseSec * Math.max(1, hoursMult) * (2 - ratio)));
        injured = { uid: victim.uid, name: victim.name, sec };
      }
    }

    return { scrap, lunarShards, xp, foundRune, injured, regionName: reg.name, efficiency, ratio };
  },

  // ---------------------------------------------------------------- ITENS
  getItemUpgradeMult(item) {
    const upg = 1 + (item?.upgradeLevel || 0) * GameConfig.curves.upgradeStatPerLevel;
    const tmp = 1 + (item?.temper || 0) * GameConfig.curves.temperStatPerLevel;
    return upg * tmp;
  },

  /** Fonte única dos atributos de um item (UI e combate usam exatamente isto). */
  getItemEffectiveStats(item) {
    const totals = { strength: 0, defense: 0, agility: 0, vitality: 0 };
    if (!item || !item.stats) return totals;
    const mult = this.getItemUpgradeMult(item);
    Object.keys(totals).forEach(k => {
      const baseStat = item.stats[k] || 0;
      totals[k] = baseStat > 0 ? SafeMath.int(baseStat * mult, 1) : 0;
    });
    return totals;
  },

  getSalvageValue(item) {
    const rCfg = GameConfig.rarities[item.rarity] || GameConfig.rarities.common;
    const upgBonus = (item.upgradeLevel || 0) * 4;
    return SafeMath.int(rCfg.scrapYield + upgBonus, 2);
  },

  getItemOriginalPrice(item) {
    if (!item) return 0;
    if (typeof item.price === 'number' && item.price > 0) {
      return SafeMath.int(item.price, 1);
    }
    const rCfg = GameConfig.rarities[item.rarity] || GameConfig.rarities.common;
    const lvl = Math.max(1, SafeMath.int(item.level || 1, 1));
    const upg = Math.max(0, SafeMath.int(item.upgradeLevel || 0, 0));
    const baseVal = (25 + lvl * 18) * (rCfg.mult || 1) * (1 + upg * 0.25);
    return SafeMath.int(baseVal, 10);
  },

  getItemSellValue(item) {
    if (!item) return 0;
    const original = this.getItemOriginalPrice(item);
    return Math.max(1, Math.floor(original * 0.5));
  },

  compareItemWithEquipped(candidateItem, equippedItem) {
    const statKeys = ['strength', 'defense', 'agility', 'vitality'];
    const candStats = this.getItemEffectiveStats(candidateItem);
    const eqStats = equippedItem ? this.getItemEffectiveStats(equippedItem) : { strength: 0, defense: 0, agility: 0, vitality: 0 };

    const deltas = {};
    let totalScoreDelta = 0;

    statKeys.forEach(k => {
      const diff = candStats[k] - eqStats[k];
      deltas[k] = diff;
      totalScoreDelta += diff;
    });

    return {
      hasEquipped: Boolean(equippedItem),
      equippedItem,
      deltas,
      totalScoreDelta
    };
  },

  getForgeUpgradeCost(item, state) {
    const lvl = item.upgradeLevel || 0;
    const moon = this.getCurrentMoonPhase();
    const povertyBonus = state?.challenges?.completed?.vow_of_poverty ? 0.90 : 1.0;
    const mult = Math.pow(GameConfig.curves.upgradeScrapMult, lvl) * moon.forgeCostMult * povertyBonus;

    return {
      scrap: SafeMath.int(GameConfig.curves.upgradeBaseScrap * mult, 5),
      gold: SafeMath.int((40 + (item.level || 1) * 15) * mult, 20)
    };
  },

  /** Têmpera Lunar: sumidouro dos Fragmentos Lunares (até 3 níveis por item). */
  getTemperCost(item) {
    const costs = GameConfig.curves.temperCosts;
    const lvl = item?.temper || 0;
    return lvl >= costs.length ? null : costs[lvl];
  },

  getItemRuneSlots(item, state) {
    const rCfg = GameConfig.rarities[item.rarity] || GameConfig.rarities.common;
    let slots = rCfg.runeSlots || 0;
    if (item.rarity === 'epic' && state?.challenges?.completed?.bare_hands) {
      slots += 1;
    }
    return slots;
  },

  // ---------------------------------------------------------------- RUNAS
  createRune(runeId) {
    const tpl = GameConfig.runeCatalog.find(r => r.id === runeId);
    if (!tpl) return null;
    return { ...tpl, uid: `rune_${Date.now()}_${Math.random().toString(36).slice(2, 8)}` };
  },

  /** Devolve à bolsa as runas encaixadas num item que vai ser vendido/sucatado. */
  extractRunes(item) {
    return (item?.runes || []).map(id => this.createRune(id)).filter(Boolean);
  },

  getActiveRuneIds(state) {
    if (!state?.equipment) return [];
    const ids = [];
    for (const slot of ['weapon', 'armor', 'relic']) {
      const item = state.equipment[slot];
      if (item?.runes?.length) {
        ids.push(...item.runes);
      }
    }
    return ids;
  },

  // ---------------------------------------------------------------- BOLSA
  getBagCapacity() {
    return GameConfig.curves.inventoryCap;
  },

  isBagFull(state) {
    return state.inventory.length >= this.getBagCapacity();
  },

  /** Guarda na bolsa; se estiver cheia, equipamentos são sucatados automaticamente. */
  addToBag(state, item) {
    if (!this.isBagFull(state)) {
      state.inventory.push(item);
      return { stored: true, scrap: 0 };
    }
    if (item.type === 'equipment') {
      const scrap = this.getSalvageValue(item);
      state.materials.scrap += scrap;
      return { stored: false, scrap };
    }
    return { stored: false, scrap: 0 };
  },

  // ---------------------------------------------------------------- ABISMO
  /** Andares vencidos: maxFloor é a fronteira (próximo andar ainda não vencido). */
  getClearedFloors(abyss) {
    return Math.max(0, SafeMath.int(abyss?.maxFloor, 1) - 1);
  },

  /**
   * Registra uma vitória no andar `wonFloor`.
   * Vencer a fronteira avança a progressão; revisitar um andar antigo (farm) não muda nada.
   */
  applyAbyssVictory(abyss, wonFloor) {
    const progressed = wonFloor >= abyss.maxFloor;
    if (progressed) {
      abyss.maxFloor = wonFloor + 1;
      abyss.floor = abyss.maxFloor;
    }
    return progressed;
  },

  /** Navega entre andares já liberados (delta numérico ou 'top' para a fronteira). */
  stepAbyssFloor(abyss, delta) {
    const max = SafeMath.int(abyss.maxFloor, 1);
    if (delta === 'top') abyss.floor = max;
    else abyss.floor = SafeMath.clamp(abyss.floor + delta, 1, max);
    return abyss.floor;
  }
};
