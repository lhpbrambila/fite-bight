/**
 * ============================================================================
 * ARENA.JS — ARENA NOTURNA: RANKING DE UM SERVIDOR FICTÍCIO (LÓGICA PURA)
 * ============================================================================
 * - Vampiros enfrentam LOBISOMENS e lobisomens enfrentam VAMPIROS (rivais gerados por semente).
 * - Cota diária de ataques (muda com a lua) e invasões de rivais ao seu covil (poucas, com escudo).
 * - Glória estilo Elo, temporadas semanais com recompensa por posição.
 * - Tudo é determinístico a partir de `arena.serverSeed` (cada jogador tem o seu "servidor").
 */
import { GameConfig } from './config.js';
import { SafeMath, cleanText } from './utils.js';

const POOLS = {
  vampire: {
    first: ['Vladimir', 'Isadora', 'Lucian', 'Morgana', 'Cassius', 'Selene', 'Dorian', 'Lilith', 'Mikhail', 'Carmilla', 'Alaric', 'Valeska', 'Cornelius', 'Anastásia', 'Radu', 'Ophélia', 'Valentin', 'Seraphine', 'Lazar', 'Bianca', 'Silas', 'Esmeralda', 'Draven', 'Nadezhda'],
    epithet: ['o Pálido', 'Beberrão de Prata', 'Sede Antiga', 'Véu da Meia-Noite', 'o Sem Reflexo', 'Dente de Cetim', 'Senhora das Cinzas', 'o Lento Fim', 'Coração Parado', 'Lâmina de Orvalho', 'o Faminto', 'Língua de Veludo'],
    clans: ['Sangue Velho', 'Véu Rubro', 'Cripta Negra', 'Lâmina Pálida', 'Noite Eterna', 'Rosa de Ossos']
  },
  werewolf: {
    first: ['Fenrir', 'Luna', 'Garrick', 'Brynja', 'Ragnar', 'Freya', 'Ulf', 'Skadi', 'Hrolf', 'Astrid', 'Bjorn', 'Thyra', 'Sköll', 'Ylva', 'Gunnar', 'Hild', 'Varg', 'Sigrid', 'Torvald', 'Embla', 'Rurik', 'Dagny', 'Orm', 'Revna'],
    epithet: ['Presa Cinzenta', 'o Uivante', 'Pata de Ferro', 'Garra do Inverno', 'o Sem Matilha', 'Olho de Lua', 'Pelo de Cinzas', 'a Fome do Bosque', 'o Rastreador', 'Mandíbula Rubra', 'Uivo Rachado', 'o Sem Coleira'],
    clans: ['Presa Cinzenta', 'Uivo Lunar', 'Garra de Ferro', 'Bosque Rubro', 'Lua Quebrada', 'Geada Negra']
  }
};

const ARCHETYPES = {
  bruto:       { label: 'Bruto',       m: { strength: 1.25, defense: 0.90, agility: 0.90, vitality: 0.95 } },
  tanque:      { label: 'Tanque',      m: { strength: 0.90, defense: 1.25, agility: 0.85, vitality: 1.20 } },
  duelista:    { label: 'Duelista',    m: { strength: 1.05, defense: 0.85, agility: 1.35, vitality: 0.90 } },
  equilibrado: { label: 'Equilibrado', m: { strength: 1.00, defense: 1.00, agility: 1.00, vitality: 1.00 } }
};
const ARCH_IDS = Object.keys(ARCHETYPES);

const pad = (n) => String(n).padStart(2, '0');

export function hashStr(str) {
  let h = 2166136261;
  const s = String(str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function rngFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const Arena = {
  size: 40,
  baseAttacks: 5,
  maxInvasionsPerDay: 2,
  maxInvasionsPerCheck: 3,
  startRating: 1000,
  K: 32,
  minWin: 3,
  minLoss: 3,
  minLevel: 5,
  minHpPct: 0.40,
  shieldHours: 4,
  logSize: 12,
  minSeasonAttacks: 3,

  // ------------------------------------------------------------ estado
  createDefault(rng = Math.random) {
    return {
      serverSeed: Math.floor(rng() * 4294967295) + 1,
      rating: this.startRating,
      bestRating: this.startRating,
      bestRank: 0,
      day: '',
      attacksUsed: 0,
      inv: { day: '', done: 0 },
      shieldUntil: 0,
      seasonId: -1,
      seasonAttacks: 0,
      lastSeason: null,
      log: []
    };
  },

  sanitize(raw, now = Date.now()) {
    const d = this.createDefault();
    if (!raw || typeof raw !== 'object') return d;
    const ls = raw.lastSeason && typeof raw.lastSeason === 'object' ? raw.lastSeason : null;
    return {
      serverSeed: SafeMath.int(raw.serverSeed, d.serverSeed, 4294967295) || d.serverSeed,
      rating: SafeMath.int(raw.rating, this.startRating, 100000),
      bestRating: SafeMath.int(raw.bestRating, this.startRating, 100000),
      bestRank: SafeMath.int(raw.bestRank, 0, 1000),
      day: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.day)) ? String(raw.day) : '',
      attacksUsed: SafeMath.int(raw.attacksUsed, 0, 100),
      inv: {
        day: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.inv?.day)) ? String(raw.inv.day) : '',
        done: SafeMath.int(raw.inv?.done, 0, 10)
      },
      shieldUntil: Math.min(now + this.shieldHours * 3600 * 1000, SafeMath.int(raw.shieldUntil, 0, 1e15)),
      seasonId: SafeMath.int(raw.seasonId, -1, 1e7),
      seasonAttacks: SafeMath.int(raw.seasonAttacks, 0, 10000),
      lastSeason: ls ? {
        seasonId: SafeMath.int(ls.seasonId, 0, 1e7),
        rank: SafeMath.int(ls.rank, 1, 1000),
        rating: SafeMath.int(ls.rating, 0, 100000),
        reward: ls.reward ? {
          shards: SafeMath.int(ls.reward.shards, 0, 1e6),
          scrap: SafeMath.int(ls.reward.scrap, 0, 1e7),
          gold: SafeMath.int(ls.reward.gold, 0, 1e12)
        } : null
      } : null,
      log: (Array.isArray(raw.log) ? raw.log : []).slice(-this.logSize).map(e => e && typeof e === 'object' ? {
        t: SafeMath.int(e.t, 0, 1e15),
        kind: e.kind === 'defense' ? 'defense' : 'attack',
        rival: cleanText(e.rival, 60, 'Rival'),
        won: Boolean(e.won),
        delta: SafeMath.int(e.delta, -5000, 5000),
        gold: SafeMath.int(e.gold, -1e9, 1e9),
        moon: cleanText(e.moon, 20, '')
      } : null).filter(Boolean)
    };
  },

  pushLog(arena, entry) {
    arena.log = [...arena.log, entry].slice(-this.logSize);
  },

  // ------------------------------------------------------------ calendário (hora local do aparelho)
  dayKey(now) { const d = new Date(now); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; },
  dayStart(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).getTime(); },
  dayNumber(now) { const d = new Date(now); return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); },
  /** Temporadas semanais que viram na segunda-feira, 00:00 local. */
  seasonId(now) { return Math.floor((this.dayNumber(now) + 3) / 7); },
  seasonEndsAt(now) {
    const startDay = (this.seasonId(now) + 1) * 7 - 3;
    const d = new Date(startDay * 86400000);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
  },

  rolloverDay(arena, now) {
    const key = this.dayKey(now);
    if (arena.day !== key) { arena.day = key; arena.attacksUsed = 0; return true; }
    return false;
  },

  // ------------------------------------------------------------ lua
  moonEffect(faction, phaseId) {
    const table = GameConfig.arena.moon;
    const fav = faction === 'werewolf' ? 'full_moon' : 'new_moon';
    const opp = faction === 'werewolf' ? 'new_moon' : 'full_moon';
    if (phaseId === fav) return { ...table.favored, kind: 'favored' };
    if (phaseId === opp) return { ...table.opposed, kind: 'opposed' };
    return { ...(table[phaseId] || table.neutral), kind: 'neutral' };
  },
  dailyLimit(faction, phaseId) { return this.baseAttacks + (this.moonEffect(faction, phaseId).extraAttacks || 0); },
  attacksLeft(arena, faction, phaseId, now) {
    this.rolloverDay(arena, now);
    return Math.max(0, this.dailyLimit(faction, phaseId) - arena.attacksUsed);
  },

  // ------------------------------------------------------------ rivais
  /** A facção inimiga: vampiros atacam lobisomens e vice-versa. */
  rivalFaction(faction) { return faction === 'werewolf' ? 'vampire' : 'werewolf'; },

  /** `faction` é a facção do JOGADOR; os rivais gerados são da facção oposta. */
  generateRivals(faction, serverSeed, playerLevel, seasonId = 0) {
    const rivalFaction = this.rivalFaction(faction);
    const pool = POOLS[rivalFaction];
    const rng = rngFrom(hashStr(`rivals:${serverSeed}:${rivalFaction}`));
    const shiftRng = rngFrom(hashStr(`season:${serverSeed}:${seasonId}`));
    const ref = Math.max(5, SafeMath.int(playerLevel, 1));
    const used = new Set();
    const rivals = [];
    for (let i = 0; i < this.size; i++) {
      const t = i / (this.size - 1);
      let name = '';
      for (let tries = 0; tries < 40; tries++) {
        name = `${pool.first[Math.floor(rng() * pool.first.length)]} ${pool.epithet[Math.floor(rng() * pool.epithet.length)]}`;
        if (!used.has(name)) break;
      }
      if (used.has(name)) name = `${name} ${i + 1}`;
      used.add(name);
      const f = 1.30 - t * 0.80 + (rng() - 0.5) * 0.08;
      const rating = Math.round(2100 - t * 1300 + (rng() - 0.5) * 50 + (shiftRng() - 0.5) * 120);
      const archetype = ARCH_IDS[Math.floor(rng() * ARCH_IDS.length)];
      const level = Math.max(1, Math.round(ref * f));
      const clan = pool.clans[Math.floor(rng() * pool.clans.length)];
      rivals.push({
        id: `rv_${i}`, name, clan, archetype, archetypeLabel: ARCHETYPES[archetype].label,
        rating: Math.max(100, rating), level, f,
        stats: this.rivalStats(level, archetype, 0.85 + 0.7 * (f - 0.5))
      });
    }
    return rivals;
  },

  rivalStats(level, archetype, power = 1) {
    const m = (ARCHETYPES[archetype] || ARCHETYPES.equilibrado).m;
    const base = (5 + level * 3.2) * (1 + level / 30) * power;
    return {
      strength: SafeMath.int(base * m.strength, 3),
      defense: SafeMath.int(base * 0.85 * m.defense, 2),
      agility: SafeMath.int(base * 0.80 * m.agility, 2),
      vitality: SafeMath.int(base * 1.10 * m.vitality, 4)
    };
  },

  /** Ranking completo (rivais + jogador), do melhor para o pior. */
  standings(arena, rivals, playerName, playerLevel) {
    const list = rivals.map(r => ({ id: r.id, name: r.name, clan: r.clan, rating: r.rating, level: r.level, isPlayer: false }));
    list.push({ id: 'me', name: playerName, clan: '', rating: arena.rating, level: playerLevel, isPlayer: true });
    list.sort((a, b) => (b.rating - a.rating) || (a.isPlayer ? 1 : -1));
    list.forEach((e, i) => { e.rank = i + 1; });
    return list;
  },
  /** Rivais da temporada atual para este jogador (consistentes entre UI, ataque e invasão). */
  currentRivals(state, now = Date.now()) {
    const sid = state.arena.seasonId >= 0 ? state.arena.seasonId : this.seasonId(now);
    return this.generateRivals(state.faction, state.arena.serverSeed, state.level, sid);
  },
  rankOf(arena, rivals) { return rivals.filter(r => r.rating > arena.rating).length + 1; },

  /** Converte rival em inimigo de combate (`faction` = facção do jogador). */
  toEnemy(rival, faction) {
    return {
      id: rival.id, isBoss: false, isRival: true,
      name: `${rival.name}`, tier: 'RIVAL',
      iconKey: GameConfig.factions[this.rivalFaction(faction)]?.iconKey || 'combat.target',
      level: rival.level, difficultyLabel: rival.archetypeLabel, stats: { ...rival.stats }
    };
  },

  /** Dica de dificuldade comparando "poder" de atributos. */
  power(stats) { return stats.strength * 1.6 + stats.defense + stats.agility * 0.8 + stats.vitality * 1.2; },
  difficulty(playerStats, rival) {
    const r = this.power(rival.stats) / Math.max(1, this.power(playerStats));
    if (r < 0.75) return { id: 'easy', label: 'Fácil' };
    if (r < 1.05) return { id: 'even', label: 'Equilibrado' };
    if (r < 1.40) return { id: 'hard', label: 'Difícil' };
    return { id: 'deadly', label: 'Mortal' };
  },

  // ------------------------------------------------------------ glória (Elo)
  expected(me, other) { return 1 / (1 + Math.pow(10, (other - me) / 400)); },

  gloryDelta(arena, rival, won, moonFx, kind = 'attack') {
    const exp = this.expected(arena.rating, rival.rating);
    let d;
    if (kind === 'attack') {
      d = won ? Math.max(this.minWin, Math.round(this.K * (1 - exp))) * moonFx.gainMult
              : -Math.max(this.minLoss, Math.round(this.K * exp)) * moonFx.lossMult;
    } else {
      d = won ? Math.max(2, Math.round(this.K * 0.5 * (1 - exp))) * moonFx.gainMult
              : -Math.max(this.minLoss, Math.round(this.K * 0.6 * exp)) * moonFx.lossMult;
    }
    return Math.round(d);
  },

  applyGlory(arena, delta) {
    arena.rating = Math.max(0, arena.rating + delta);
    arena.bestRating = Math.max(arena.bestRating, arena.rating);
  },

  /** Ouro roubado numa derrota de defesa: pequeno e com teto. */
  lootStolen(gold, level) { return Math.max(0, Math.min(Math.round(gold * 0.02), level * 40)); },
  defenseReward(level) { return level * 8; },

  // ------------------------------------------------------------ invasões
  scheduleInvasions(arena, key) {
    const rng = rngFrom(hashStr(`inv:${arena.serverSeed}:${key}`));
    const roll = rng();
    const n = roll < 0.35 ? 0 : (roll < 0.85 ? 1 : 2);
    const start = this.dayStart(key);
    const H = 3600 * 1000;
    if (n === 0) return [];
    if (n === 1) return [start + (9 + rng() * 13) * H];
    return [start + (8 + rng() * 6) * H, start + (17 + rng() * 6) * H];
  },

  /** Invasões já vencidas e ainda não resolvidas (ontem registrado + hoje). */
  dueInvasions(arena, now) {
    const today = this.dayKey(now);
    const days = [];
    if (arena.inv.day && arena.inv.day !== today) days.push(arena.inv.day);
    days.push(today);
    const due = [];
    for (const day of days) {
      const sched = this.scheduleInvasions(arena, day).slice(0, this.maxInvasionsPerDay);
      const done = arena.inv.day === day ? arena.inv.done : 0;
      for (let i = done; i < sched.length; i++) if (sched[i] <= now) due.push({ day, idx: i, at: sched[i] });
    }
    return due.slice(0, this.maxInvasionsPerCheck);
  },

  markResolved(arena, ev) {
    if (arena.inv.day === ev.day) arena.inv.done = Math.max(arena.inv.done, ev.idx + 1);
    else arena.inv = { day: ev.day, done: ev.idx + 1 };
  },
  /** Descarta o que ficou para trás sem resolver (limite por checagem). */
  skipAllPast(arena, now) {
    this.dueInvasions(arena, now); // apenas leitura
    const today = this.dayKey(now);
    const sched = this.scheduleInvasions(arena, today);
    arena.inv = { day: today, done: sched.filter(t => t <= now).length };
  },

  pickInvader(arena, rivals, ev) {
    const rng = rngFrom(hashStr(`inv-pick:${arena.serverSeed}:${ev.day}:${ev.idx}`));
    const near = rivals.filter(r => Math.abs(r.rating - arena.rating) <= 300);
    const list = near.length ? near : [...rivals].sort((a, b) => Math.abs(a.rating - arena.rating) - Math.abs(b.rating - arena.rating)).slice(0, 5);
    return list[Math.floor(rng() * list.length) % list.length];
  },

  isShielded(arena, now) { return arena.shieldUntil > now; },

  // ------------------------------------------------------------ temporada
  seasonReward(rank, level, attacks) {
    if (attacks < this.minSeasonAttacks) return null;
    const tiers = GameConfig.arena.seasonRewards;
    const t = tiers.find(x => rank <= x.maxRank) || tiers[tiers.length - 1];
    return { shards: t.shards, scrap: t.scrap, gold: t.goldPerLevel * Math.max(1, level) };
  },

  /** Vira a temporada se necessário. Retorna o resultado da temporada que acabou (ou null). */
  rollSeason(arena, faction, level, now) {
    const current = this.seasonId(now);
    if (arena.seasonId === current) return null;
    if (arena.seasonId < 0) { arena.seasonId = current; return null; }
    const old = arena.seasonId;
    const rivals = this.generateRivals(faction, arena.serverSeed, level, old);
    const rank = this.rankOf(arena, rivals);
    const result = { seasonId: old, rank, rating: arena.rating, reward: this.seasonReward(rank, level, arena.seasonAttacks) };
    arena.bestRank = arena.bestRank ? Math.min(arena.bestRank, rank) : rank;
    arena.lastSeason = result;
    arena.rating = Math.round(this.startRating + (arena.rating - this.startRating) * 0.5);
    arena.seasonAttacks = 0;
    arena.seasonId = current;
    return result;
  }
};
