/**
 * ============================================================================
 * HALL.JS — HALL DOS IMORTAIS (REGISTRO DE VIDAS ENCERRADAS NO DESPERTAR)
 * ============================================================================
 */
import { GameConfig } from './config.js';
import { SafeMath, cleanText } from './utils.js';
import { Narrative } from './narrative.js';

export const Hall = {
  maxEntries: 30,

  buildEntry(state, essenceGain, now = Date.now()) {
    const life = state.lifeStartedAt ? Math.max(0, Math.floor((now - state.lifeStartedAt) / 1000)) : 0;
    return {
      name: cleanText(state.name, 18, 'Iniciado'),
      faction: GameConfig.factions[state.faction] ? state.faction : 'vampire',
      cycle: (state.prestige?.count || 0) + 1,
      level: state.level,
      floors: Math.max(0, (state.abyss?.maxFloor || 1) - 1),
      bosses: state.bossesDefeated || 0,
      essence: Math.max(0, SafeMath.int(essenceGain, 0)),
      lifeSec: life,
      challenge: state.challenges?.active || null,
      title: Narrative.getTitle(state.lifetime || {}),
      at: now
    };
  },

  /** Acrescenta e mantém só as últimas maxEntries. Não muta o original. */
  push(hall, entry) {
    return [...(hall || []), entry].slice(-this.maxEntries);
  },

  sanitize(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.slice(-this.maxEntries).map(e => {
      if (!e || typeof e !== 'object') return null;
      return {
        name: cleanText(e.name, 18, 'Iniciado'),
        faction: GameConfig.factions[e.faction] ? e.faction : 'vampire',
        cycle: SafeMath.int(e.cycle, 1, 1e6),
        level: SafeMath.int(e.level, 1, 100000),
        floors: SafeMath.int(e.floors, 0, 1e6),
        bosses: SafeMath.int(e.bosses, 0, 1e6),
        essence: SafeMath.int(e.essence, 0, 1e12),
        lifeSec: SafeMath.int(e.lifeSec, 0, 1e9),
        challenge: GameConfig.prestige.challenges[e.challenge] ? e.challenge : null,
        title: cleanText(e.title, 40, ''),
        at: SafeMath.int(e.at, 0, 1e15)
      };
    }).filter(Boolean);
  },

  bests(hall) {
    const list = hall || [];
    const timed = list.filter(e => e.lifeSec > 0);
    return {
      lives: list.length,
      bestLevel: list.reduce((m, e) => Math.max(m, e.level), 0),
      deepest: list.reduce((m, e) => Math.max(m, e.floors), 0),
      fastestSec: timed.length ? Math.min(...timed.map(e => e.lifeSec)) : 0,
      totalEssence: list.reduce((s, e) => s + e.essence, 0)
    };
  }
};
