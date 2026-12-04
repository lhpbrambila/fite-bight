/**
 * ============================================================================
 * NEMESIS.JS — O RIVAL QUE CRESCE COM SUAS DERROTAS (LÓGICA PURA)
 * ============================================================================
 * - Ao perder uma caçada comum (nível >= 3) pode nascer um Nêmesis (35%), moldado no inimigo que o derrotou.
 * - Cada nova derrota para ele o fortalece (até maxWins). Só existe um por vez.
 * - Vencê-lo rende um prêmio grande e conta para a conquista "Algoz de Nêmesis".
 * - O Despertar apaga o rancor (o Nêmesis some).
 */
import { GameConfig } from './config.js';
import { Generators } from './generators.js';
import { SafeMath, cleanText } from './utils.js';

export const NEMESIS_EPITHETS = [
  'o Rancoroso', 'Língua de Cinza', 'a Sombra Paciente', 'Mão Sem Perdão', 'o Que Lembra',
  'Coração de Ferrugem', 'o Credor', 'Olho de Corvo', 'a Dívida Viva', 'o Insone', 'Voz de Sino Rachado', 'o Último Convite'
];

export const Nemesis = {
  maxWins: 8,
  spawnChance: 0.35,
  minSpawnLevel: 3,

  energyCost() { return GameConfig.curves.huntEnergyCost * 2; },

  /** Chamado em toda derrota numa caçada comum ou contra o próprio Nêmesis. Retorna evento ou null. */
  onDefeat(state, enemy, rng = Math.random) {
    if (!enemy || enemy.isAbyss || enemy.isRival || (enemy.isBoss && !enemy.isNemesis)) return null;
    if (state.nemesis && enemy.isNemesis) {
      const n = state.nemesis;
      n.wins = Math.min(this.maxWins, n.wins + 1);
      n.level += 1;
      return { type: 'grew', nemesis: n };
    }
    if (!state.nemesis && !enemy.isNemesis && enemy.level >= this.minSpawnLevel && rng() < this.spawnChance) {
      state.nemesis = {
        name: cleanText(enemy.name, 40, 'Sombra'),
        epithet: NEMESIS_EPITHETS[Math.floor(rng() * NEMESIS_EPITHETS.length) % NEMESIS_EPITHETS.length],
        level: enemy.level + 1,
        wins: 1,
        iconKey: typeof enemy.iconKey === 'string' ? enemy.iconKey : 'combat.target',
        born: Date.now()
      };
      return { type: 'born', nemesis: state.nemesis };
    }
    return null;
  },

  /** Inimigo de combate a partir do registro do Nêmesis. */
  generateEnemy(nem, playerLevel) {
    const lvl = Math.max(nem.level, SafeMath.int(playerLevel, 1) + 1);
    const mult = (1.0 + 0.14 * nem.wins * Math.min(1, lvl / 15)) * (1 + lvl / 40);
    const base = SafeMath.int((5 + lvl * 3.2) * mult, 4);
    return {
      id: `nemesis_${nem.born}`,
      isBoss: false,
      isNemesis: true,
      name: `${nem.name}, ${nem.epithet}`,
      tier: 'NÊMESIS',
      iconKey: nem.iconKey || 'combat.target',
      level: lvl,
      difficultyLabel: 'Pessoal',
      stats: {
        strength: base,
        defense: SafeMath.int(base * 0.85, 3),
        agility: SafeMath.int(base * 0.8, 3),
        vitality: SafeMath.int(base * 1.1, 4)
      }
    };
  },

  /** Bônus por vencer (somados às recompensas normais da batalha). */
  victoryBonus(nem, level, rng = Math.random) {
    const rarity = nem.wins >= 5 ? GameConfig.rarities.epic : GameConfig.rarities.rare;
    return {
      goldMult: 3,
      scrap: 8 + 6 * nem.wins,
      shards: 2 + nem.wins,
      item: Generators.generateEquipment(level, rarity, 0.1 * nem.wins),
      rng
    };
  },

  sanitize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = cleanText(raw.name, 40, '');
    if (!name) return null;
    return {
      name,
      epithet: cleanText(raw.epithet, 40, NEMESIS_EPITHETS[0]),
      level: SafeMath.int(raw.level, 1, 100000),
      wins: SafeMath.int(raw.wins, 1, Nemesis.maxWins),
      iconKey: /^[a-zA-Z]+\.[a-zA-Z_]+$/.test(String(raw.iconKey || '')) ? String(raw.iconKey) : 'combat.target',
      born: SafeMath.int(raw.born, 0, 1e15)
    };
  }
};
