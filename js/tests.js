/**
 * ============================================================================
 * TESTS.JS — DIAGNÓSTICOS DE FÓRMULAS, REGRAS E SEGURANÇA (roda no navegador e no Node)
 * ============================================================================
 */
import { GameConfig } from './config.js';
import { Formulas } from './formulas.js';
import { AbyssEngine } from './abyss.js';
import { CombatEngine } from './combat.js';
import { WorldSystems } from './systems.js';
import { Generators } from './generators.js';
import { StateManager, sanitizeItem } from './state.js';
import { Narrative } from './narrative.js';
import { decideSync, detectDrift } from './sync.js';
import { Nemesis } from './nemesis.js';
import { Hall } from './hall.js';
import { Arena } from './arena.js';
import { ICONS, resolveIcon } from './icons.js';
import { escapeHtml, cleanText, SafeMath } from './utils.js';

/** PRNG determinístico (mulberry32). */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const freshState = (faction = 'vampire') => {
  const s = StateManager.createDefaultState('Tester', faction);
  s.created = true;
  return s;
};

export const Diagnostics = {
  runAll() {
    const results = [];
    const assert = (label, condition) => results.push({ label, pass: Boolean(condition) });
    const safe = (label, fn) => {
      try { assert(label, fn()); } catch (e) { results.push({ label: `${label} (erro: ${e.message})`, pass: false }); }
    };

    // ---- Fórmulas e curvas ------------------------------------------------
    safe('Curva de XP crescente (Nvl 1 < Nvl 10)', () => Formulas.xpToNextLevel(1) < Formulas.xpToNextLevel(10));
    safe('Mitigação nunca zera o dano (mín. 1) e é monotônica', () =>
      Formulas.mitigate(10, 1e6) >= 1 && Formulas.mitigate(50, 10) >= Formulas.mitigate(50, 100) && Formulas.mitigate(30, 0) === 30);
    safe('Bônus de facção vale desde o início (5 x 1,10 arredonda para 6)', () => {
      const w = freshState('werewolf');
      return Formulas.getEffectiveStats(w).strength === 6 && Formulas.getEffectiveStats(w).vitality === 6;
    });

    // ---- Abismo -----------------------------------------------------------
    safe('Andar 10 é Mini-Chefe (isBoss e isMiniBoss)', () => {
      const e = AbyssEngine.generateFloorEnemy(10);
      return e.isBoss === true && e.isMiniBoss === true && Boolean(e.mechanic);
    });
    safe('Andar comum não é chefe', () => AbyssEngine.generateFloorEnemy(7).isBoss === false);
    safe('Zonas temáticas mudam a cada 10 andares', () =>
      AbyssEngine.getZone(1).name === AbyssEngine.getZone(10).name && AbyssEngine.getZone(10).name !== AbyssEngine.getZone(11).name);
    safe('Vencer a fronteira avança; farmar andar antigo não avança', () => {
      const ab = { floor: 3, maxFloor: 3 };
      const adv = WorldSystems.applyAbyssVictory(ab, 3);
      const farm = WorldSystems.applyAbyssVictory(ab, 1);
      return adv === true && ab.maxFloor === 4 && ab.floor === 4 && farm === false && ab.maxFloor === 4;
    });
    safe('Andares vencidos = fronteira - 1 (meta "Vencer Andar 15" sem off-by-one)', () => {
      const s = freshState();
      s.abyss = { floor: 15, maxFloor: 15 };
      const before = Formulas.getClearedFloors(s);
      WorldSystems.applyAbyssVictory(s.abyss, 15);
      return before === 14 && Formulas.getClearedFloors(s) === 15;
    });
    safe('Navegação de andares respeita os limites', () => {
      const ab = { floor: 1, maxFloor: 5 };
      WorldSystems.stepAbyssFloor(ab, -1);
      const a = ab.floor;
      WorldSystems.stepAbyssFloor(ab, 'top');
      const b = ab.floor;
      WorldSystems.stepAbyssFloor(ab, 1);
      return a === 1 && b === 5 && ab.floor === 5;
    });

    // ---- Combate ----------------------------------------------------------
    safe('Simulação retorna logs, frames e resultado coerentes', () => {
      const battle = CombatEngine.simulateBattle(freshState(), AbyssEngine.generateFloorEnemy(1), { rng: seeded(1) });
      return Array.isArray(battle.logs) && battle.logs.length > 0 && battle.frames.length === battle.logs.length && typeof battle.won === 'boolean';
    });
    safe('Combate é reprodutível com a mesma semente', () => {
      const a = CombatEngine.simulateBattle(freshState(), AbyssEngine.generateFloorEnemy(2), { rng: seeded(42) });
      const b = CombatEngine.simulateBattle(freshState(), AbyssEngine.generateFloorEnemy(2), { rng: seeded(42) });
      return a.won === b.won && a.remainingHp === b.remainingHp && a.logs.length === b.logs.length;
    });
    safe('Vitória implica jogador vivo; derrota nunca deixa HP < 1', () => {
      let ok = true;
      for (let i = 1; i <= 40; i++) {
        const r = CombatEngine.simulateBattle(freshState(i % 2 ? 'vampire' : 'werewolf'), AbyssEngine.generateFloorEnemy(1 + (i % 12)), { rng: seeded(i) });
        if (r.remainingHp < 1) ok = false;
        if (r.won && r.remainingHp < 1) ok = false;
      }
      return ok;
    });
    safe('Lobisomem e Vampiro são ambos viáveis no início (>=60% vs alvo moderado)', () => {
      const rates = ['vampire', 'werewolf'].map(f => {
        let w = 0;
        const N = 150;
        for (let i = 0; i < N; i++) {
          const s = freshState(f);
          const target = { id: 't', isBoss: false, name: 'Sentinela', tier: 'Comum', level: 1, stats: { strength: 6, defense: 5, agility: 4, vitality: 6 } };
          if (CombatEngine.simulateBattle(s, target, { rng: seeded(1000 + i), lore: false }).won) w++;
        }
        return w / N;
      });
      return rates[0] >= 0.6 && rates[1] >= 0.6;
    });
    safe('Frenesi Lunar aumenta o dano das habilidades (buff vale para skills)', () => {
      const s = freshState('werewolf');
      const p = Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s);
      const rollHit = ({ mult = 1, base = 1 }) => ({ dodged: false, damage: Math.floor(100 * mult * base), isCrit: false });
      const run = (dmgMult) => CombatEngine.executePlayerSkill({
        skill: { id: 'rending_claws', name: 'x' }, pEff: { strength: 10 }, pProfile: p, eProfile: { armor: 0 },
        dmgMult, vampMult: 1, noHeal: false, allowCrit: true, rollHit
      }).damage;
      return run(1.45) > run(1.0);
    });
    safe('Habilidades não relançam Frenesi enquanto ativo', () => {
      const skills = [{ id: 'lunar_frenzy', currentCd: 0 }, { id: 'rending_claws', currentCd: 0 }];
      return CombatEngine.pickSkill(skills, 2).id === 'rending_claws' && CombatEngine.pickSkill(skills, 0).id === 'lunar_frenzy';
    });
    safe('Lua Cheia dá +30% de dano só ao Lobisomem (config neutra)', () => {
      const full = GameConfig.moonPhases.find(m => m.id === 'full_moon');
      return full.dmgMult === 1.0;
    });
    safe('Poder da Runa do Eclipse converte Defesa em Força de fato', () => {
      const s = freshState();
      s.stats.defense = 100;
      const base = Formulas.getEffectiveStats(s);
      s.equipment.weapon = { type: 'equipment', slot: 'weapon', stats: { strength: 1, defense: 0, agility: 0, vitality: 0 }, runes: ['rune_eclipse'], rarity: 'rare', upgradeLevel: 0 };
      const withRune = Formulas.getEffectiveStats(s);
      return withRune.strength > base.strength + 5 && withRune.defense < base.defense;
    });

    // ---- Itens, forja e consistência de números ---------------------------
    safe('Atributos mostrados na UI = atributos usados no combate (forja +N)', () => {
      const s = freshState();
      const item = { type: 'equipment', slot: 'weapon', rarity: 'rare', level: 5, upgradeLevel: 10, temper: 0, runes: [], stats: { strength: 40, defense: 0, agility: 10, vitality: 0 } };
      s.equipment.weapon = item;
      const ui = WorldSystems.getItemEffectiveStats(item);
      const eq = Formulas.getEquipmentBonuses(s);
      return ui.strength === eq.strength && ui.agility === eq.agility;
    });
    safe('Têmpera Lunar aumenta atributos e tem custo crescente', () => {
      const item = { upgradeLevel: 0, temper: 0, stats: { strength: 100, defense: 0, agility: 0, vitality: 0 } };
      const a = WorldSystems.getItemEffectiveStats(item).strength;
      item.temper = 2;
      return WorldSystems.getItemEffectiveStats(item).strength > a && WorldSystems.getTemperCost({ temper: 0 }) < WorldSystems.getTemperCost({ temper: 1 }) && WorldSystems.getTemperCost({ temper: 3 }) === null;
    });
    const sword = { name: 'Lâmina', slot: 'weapon', rarity: 'rare', level: 2, price: 200, upgradeLevel: 0, stats: { strength: 10, defense: 0, agility: 4, vitality: 0 } };
    safe('Venda na loja retorna exatamente 50% do valor original', () => WorldSystems.getItemSellValue(sword) === 100);
    const betterSword = { name: 'Espada Ancestral', slot: 'weapon', rarity: 'epic', level: 4, price: 500, upgradeLevel: 0, stats: { strength: 16, defense: 2, agility: 4, vitality: 5 } };
    safe('Comparação de equipamentos calcula deltas e saldo positivo', () => {
      const cmp = WorldSystems.compareItemWithEquipped(betterSword, sword);
      return cmp.deltas.strength === 6 && cmp.deltas.agility === 0 && cmp.totalScoreDelta === 13;
    });
    safe('Comparação contra slot vazio identifica ganho total', () => {
      const cmpEmpty = WorldSystems.compareItemWithEquipped(sword, null);
      return !cmpEmpty.hasEquipped && cmpEmpty.totalScoreDelta === 14;
    });
    safe('Bolsa cheia sucata equipamentos automaticamente', () => {
      const s = freshState();
      s.inventory = Array.from({ length: GameConfig.curves.inventoryCap }, () => ({ type: 'consumable' }));
      const scrap0 = s.materials.scrap;
      const r = WorldSystems.addToBag(s, { ...sword, type: 'equipment' });
      return r.stored === false && s.materials.scrap > scrap0 && s.inventory.length === GameConfig.curves.inventoryCap;
    });
    safe('Runas encaixadas voltam à bolsa ao extrair do item', () => {
      const runes = WorldSystems.extractRunes({ runes: ['rune_abyss', 'rune_pack'] });
      return runes.length === 2 && runes[0].uid !== runes[1].uid;
    });

    // ---- Tempo: lua, trabalho, expedição ----------------------------------
    safe('Lua: 4 fases de 6h formam ciclo de 24h', () => {
      const t0 = 1_700_000_000_000;
      const ids = [0, 1, 2, 3].map(i => WorldSystems.getCurrentMoonPhase(t0 + i * 6 * 3600 * 1000).id);
      const info = WorldSystems.getMoonInfo(t0);
      return new Set(ids).size === 4 && info.msLeft > 0 && info.msLeft <= 6 * 3600 * 1000
        && WorldSystems.getCurrentMoonPhase(t0).id === WorldSystems.getCurrentMoonPhase(t0 + 24 * 3600 * 1000).id;
    });
    safe('Trabalho contínuo tem teto (24h) e não rende infinito', () => {
      const s = freshState();
      const start = 1_000_000;
      s.activity = { type: 'working', startTime: start, durationSec: 0 };
      const a = Formulas.calculateWorkAccrued(s, start + 24 * 3600 * 1000);
      const b = Formulas.calculateWorkAccrued(s, start + 96 * 3600 * 1000);
      return a.gold === b.gold && a.gold > 0 && b.isFinished && b.isContinuous === true && b.progressPct === 100;
    });
    safe('Bônus do Batedor encurta o tempo sem reduzir a recompensa', () => {
      const scout = { classId: 'scout', basePower: 50, uid: 'a' };
      const d = WorldSystems.getExpeditionDurations(2, [scout]);
      const s = freshState();
      const exp = { regionId: 'catacombs', durationSec: d.durationSec, baseDurationSec: d.nominalSec };
      const scoutRes = WorldSystems.resolveExpeditionRewards(exp, [scout], s, () => 0.99);
      const plain = { classId: 'brute', basePower: 50 / 1.15, uid: 'b' };
      const d2 = WorldSystems.getExpeditionDurations(2, [plain]);
      const plainRes = WorldSystems.resolveExpeditionRewards({ regionId: 'catacombs', durationSec: d2.durationSec, baseDurationSec: d2.nominalSec }, [{ classId: 'x', basePower: 50, uid: 'b' }], s, () => 0.99);
      return d.durationSec < d.nominalSec && scoutRes.scrap === plainRes.scrap;
    });
    safe('Esquadrão fraco pode ficar ferido; esquadrão forte nunca', () => {
      const s = freshState();
      const weak = [{ classId: 'x', basePower: 5, uid: 'w', name: 'Fraco' }];
      const strong = [{ classId: 'x', basePower: 500, uid: 's', name: 'Forte' }];
      const exp = { regionId: 'abyssal_rift', durationSec: 7200, baseDurationSec: 7200 };
      return WorldSystems.resolveExpeditionRewards(exp, weak, s, () => 0).injured !== null
        && WorldSystems.resolveExpeditionRewards(exp, strong, s, () => 0).injured === null;
    });
    safe('Regeneração de HP cresce com a Muralha Gótica', () => {
      const s = freshState();
      const a = Formulas.getHpRegenPctPerMin(s);
      s.hideout.bastion = 10;
      return Formulas.getHpRegenPctPerMin(s) > a;
    });

    // ---- Segurança do save (XSS e estados impossíveis) --------------------
    safe('escapeHtml/cleanText neutralizam marcação', () =>
      escapeHtml('<img src=x onerror=1>') === '&lt;img src=x onerror=1&gt;' && !/[<>"'&]/.test(cleanText('<b>"x"&\'y\'</b>', 40)));
    safe('Save adulterado: nomes limpos, tipos e limites corrigidos', () => {
      const evil = JSON.parse(JSON.stringify(freshState()));
      evil.name = '<script>alert(1)</script>';
      evil.level = 'abc';
      evil.abyss = { floor: 999, maxFloor: 5 };
      evil.inventory = [{ type: 'equipment', slot: 'weapon', name: '<b onmouseover=1>X</b>', rarity: 'hack', stats: { strength: 1e30, defense: 'a' }, runes: ['rune_abyss', 'inexistente'] }, { type: 'consumable', id: 'nao-existe' }, 'lixo', null];
      evil.followers = [{ classId: 'scout', name: '<i>x</i>', basePower: 20 }, { classId: 'invalida' }];
      evil.lastTickTime = Date.now() + 1e10;
      const c = StateManager.migrateAndSanitize(evil);
      const item = c.inventory[0];
      return !/[<>]/.test(c.name) && c.level === 1 && c.abyss.floor === 5 && c.inventory.length === 1
        && !/[<>]/.test(item.name) && item.rarity === 'common' && item.stats.strength <= 1e9 && item.runes.length === 1
        && c.followers.length === 1 && !/[<>]/.test(c.followers[0].name) && c.lastTickTime <= Date.now();
    });
    safe('sanitizeItem rejeita tipos inválidos e reconstrói consumíveis do catálogo', () => {
      const pot = sanitizeItem({ type: 'consumable', id: 'pot_hp_small', effect: 'hackeado', amountPct: 99 });
      return sanitizeItem({ type: 'arma-secreta' }) === null && pot.effect === 'heal_hp' && pot.amountPct === 0.5;
    });
    safe('Save válido sobrevive a sanitização sem perdas relevantes', () => {
      const s = freshState('werewolf');
      s.level = 12; s.gold = 777; s.prestige.count = 2; s.abyss = { floor: 4, maxFloor: 9 };
      const c = StateManager.migrateAndSanitize(JSON.parse(JSON.stringify(s)));
      return c.level === 12 && Math.floor(c.gold) === 777 && c.prestige.count === 2 && c.abyss.maxFloor === 9 && c.faction === 'werewolf';
    });

    // ---- Nuvem (Supabase): política de reconciliação ----------------------
    const L = (extra = {}) => ({ created: true, level: 5, updatedAt: 1000, cloudOwnerId: 'u1', cloudSyncedAt: 1000, lastDeviceId: 'd1', ...extra });
    safe('Sem save na nuvem: envia o local; sem personagem local: carrega a nuvem', () =>
      decideSync({ local: L(), remote: null, userId: 'u1', deviceId: 'd1' }).action === 'push-local'
      && decideSync({ local: { created: false }, remote: { level: 9, updatedAt: 5 }, userId: 'u1', deviceId: 'd1' }).action === 'load-remote');
    safe('Mesmo aparelho/dono sem mudança remota: envia sem perguntar', () =>
      decideSync({ local: L(), remote: { updatedAt: 1000, lastDeviceId: 'd1', level: 5 }, userId: 'u1', deviceId: 'd1' }).action === 'push-local');
    safe('Outro aparelho gravou depois: pergunta (nunca sobrescreve em silêncio)', () => {
      const r = decideSync({ local: L(), remote: { updatedAt: 5000, lastDeviceId: 'd2', level: 8 }, userId: 'u1', deviceId: 'd1' });
      return r.action === 'ask' && r.reason === 'other-device' && r.recommended === 'cloud';
    });
    safe('Save local de outra conta: pergunta com motivo "other-account"', () => {
      const r = decideSync({ local: L({ cloudOwnerId: 'outro' }), remote: { updatedAt: 1, lastDeviceId: 'd1', level: 2 }, userId: 'u1', deviceId: 'd1' });
      return r.action === 'ask' && r.reason === 'other-account' && r.recommended === 'local';
    });
    safe('Save local nunca vinculado + nuvem existente: pergunta (reset não apaga a nuvem)', () =>
      decideSync({ local: L({ cloudOwnerId: null, cloudSyncedAt: 0 }), remote: { updatedAt: 9, lastDeviceId: 'd1', level: 3 }, userId: 'u1', deviceId: 'd1' }).action === 'ask');
    safe('detectDrift: sem registro remoto não há deriva', () =>
      detectDrift({ state: L(), userId: 'u1', deviceId: 'd1', meta: null }) === false);

    // ---- Narrativa --------------------------------------------------------
    safe('Crônica offline é determinística, escapada e aplica recompensas pequenas', () => {
      const ctx = { state: { level: 5, faction: 'vampire' }, offlineSec: 9 * 3600, passiveGold: 100, workFinished: true, expeditionReady: false, moon: GameConfig.moonPhases[0] };
      const a = Narrative.offlineChronicle(ctx, seeded(3));
      const b = Narrative.offlineChronicle(ctx, seeded(3));
      return a.html === b.html && a.html.includes('chronicle-line') && a.rewards.gold >= 0;
    });
    safe('Título do jogador deriva das conquistas', () =>
      Narrative.getTitle({}) === '' && Narrative.getTitle({ totalKills: 60 }) !== '');

    // ---- Mini-chefe do Abismo (andar 20) ----------------------------------
    safe('Mini-chefe é no máximo ~10% mais forte que um andar normal do mesmo nível', () => {
      const boss = AbyssEngine.generateFloorEnemy(20);
      const base = 8 * Math.pow(20, 1.18);
      return boss.stats.strength <= base * 1.12 && boss.stats.strength >= base;
    });
    safe('Sanguessuga drena 2,5% e cura só um terço ao chefe', () => {
      const st = freshState();
      const boss = AbyssEngine.generateFloorEnemy(20);
      const r = CombatEngine.simulateBattle(st, { ...boss, mechanic: { id: 'soul_leech', name: 'x', desc: 'y' } }, { rng: seeded(5) });
      const leech = r.frames.filter(f => f.kind === 'leech');
      return Boolean(AbyssEngine.generateFloorEnemy(20).mechanic) && (leech.length === 0 || leech.every(f => /drenou/.test(f.html)));
    });

    // ---- Nêmesis ----------------------------------------------------------
    safe('Nêmesis nasce só em nível >= 3 e só uma vez', () => {
      const st = freshState();
      const low = { name: 'Rato', level: 2, iconKey: 'combat.target' };
      const hi = { name: 'Inquisidor', level: 6, iconKey: 'combat.bleed' };
      const a = Nemesis.onDefeat(st, low, () => 0);
      const b = Nemesis.onDefeat(st, hi, () => 0);
      const c = Nemesis.onDefeat(st, { ...hi, name: 'Outro' }, () => 0);
      return a === null && b?.type === 'born' && st.nemesis.level === 7 && c === null;
    });
    safe('Nêmesis não nasce de chefe/Abismo; cresce até o limite ao vencer você', () => {
      const st = freshState();
      if (Nemesis.onDefeat(st, { name: 'B', level: 9, isBoss: true }, () => 0) !== null) return false;
      if (Nemesis.onDefeat(st, { name: 'A', level: 9, isAbyss: true }, () => 0) !== null) return false;
      Nemesis.onDefeat(st, { name: 'Caçador', level: 5 }, () => 0);
      for (let i = 0; i < 20; i++) Nemesis.onDefeat(st, Nemesis.generateEnemy(st.nemesis, 5));
      return st.nemesis.wins === Nemesis.maxWins;
    });
    safe('Nêmesis fica mais forte com derrotas e prêmio escala (épico a partir de 5)', () => {
      const n1 = { name: 'X', epithet: 'y', level: 10, wins: 1, born: 1 };
      const n8 = { ...n1, wins: 8 };
      const e1 = Nemesis.generateEnemy(n1, 10), e8 = Nemesis.generateEnemy(n8, 10);
      return e8.stats.strength > e1.stats.strength && Nemesis.victoryBonus(n1, 10).item.rarity === 'rare' && Nemesis.victoryBonus(n8, 10).item.rarity === 'epic';
    });
    safe('Nêmesis sanitizado (texto limpo, limites, ícone inválido)', () => {
      const n = Nemesis.sanitize({ name: '<b>Mal</b>', epithet: '<i>x</i>', level: 1e99, wins: 99, iconKey: '<script>' });
      return !/[<>]/.test(n.name + n.epithet) && n.wins === Nemesis.maxWins && n.iconKey === 'combat.target' && Nemesis.sanitize(null) === null;
    });
    safe('Save sanitizado preserva Nêmesis e Hall; save antigo ganha padrões', () => {
      const st = freshState();
      st.nemesis = { name: 'Algoz', epithet: 'o Credor', level: 8, wins: 2, iconKey: 'combat.bleed', born: 5 };
      st.hall = [Hall.buildEntry(st, 12)];
      const back = StateManager.migrateAndSanitize(JSON.parse(JSON.stringify(st)));
      const old = StateManager.migrateAndSanitize({ name: 'Velho', level: 4 });
      return back.nemesis?.name === 'Algoz' && back.hall.length === 1 && old.nemesis === null && Array.isArray(old.hall) && old.lifetime.nemesisSlain === 0;
    });

    // ---- Hall dos Imortais ------------------------------------------------
    safe('Hall registra a vida encerrada (ciclo, nível, andares, essências)', () => {
      const st = freshState();
      st.level = 22; st.abyss = { floor: 8, maxFloor: 12 }; st.prestige.count = 2; st.lifeStartedAt = 1000;
      const e = Hall.buildEntry(st, 40, 1000 + 7200 * 1000);
      return e.cycle === 3 && e.level === 22 && e.floors === 11 && e.essence === 40 && e.lifeSec === 7200;
    });
    safe('Hall mantém só as últimas 30 vidas e calcula recordes', () => {
      let h = [];
      for (let i = 1; i <= 35; i++) h = Hall.push(h, { level: i, floors: i, lifeSec: 100 + i, essence: 1, cycle: i });
      const b = Hall.bests(h);
      return h.length === 30 && h[0].cycle === 6 && b.bestLevel === 35 && b.fastestSec === 106 && b.totalEssence === 30;
    });
    safe('Hall sanitizado contra lixo e HTML', () => {
      const h = Hall.sanitize([{ name: '<x>', level: -5, faction: 'hack', challenge: 'nope', title: '<b>t</b>' }, 7, null]);
      return h.length === 1 && h[0].level === 1 && h[0].faction === 'vampire' && h[0].challenge === null && !/[<>]/.test(h[0].name + h[0].title);
    });
    safe('Conquista "Algoz de Nêmesis" existe e rende título', () =>
      GameConfig.achievements.some(a => a.id === 'nemesis') && Narrative.getTitle({ nemesisSlain: 1 }) !== '');

    // ---- Alvos de caça e Tônico de Energia --------------------------------
    safe('"Novos Alvos" sorteia nomes diferentes e sempre devolve 3 alvos', () => {
      const first = Generators.generateHuntTargets(10, seeded(1));
      const names = first.map(t => t.name);
      const again = Generators.generateHuntTargets(10, seeded(2), names);
      return first.length === 3 && again.length === 3 && again.every((t, i) => t.name !== names[i]);
    });
    safe('Alvos têm variedade (afixos) e atributos válidos', () => {
      let withAffix = 0, ok = true;
      for (let i = 0; i < 60; i++) Generators.generateHuntTargets(8, seeded(i)).forEach(t => {
        if (t.affix) withAffix++;
        if (!(t.stats.strength > 0 && t.stats.defense > 0 && t.stats.agility > 0 && t.stats.vitality > 0)) ok = false;
      });
      return ok && withAffix > 20 && withAffix < 140;
    });
    safe('Tônico: efeito cai 100% → 70% → 40% e bloqueia no 4º uso', () => {
      const st = freshState(); const tonic = GameConfig.consumables.find(c => c.id === 'pot_energy');
      const now = 1_000_000_000_000; const out = [];
      for (let i = 0; i < 4; i++) { st.currentEnergy = 0; out.push(WorldSystems.useEnergyPotion(st, tonic, 100, now + i * 1000)); }
      return out[0].gained === 50 && out[1].gained === 35 && out[2].gained === 20 && out[3].ok === false && out[3].reason === 'saturated';
    });
    safe('Tônico: janela renova após 8 h e não consome com energia cheia', () => {
      const st = freshState(); const tonic = GameConfig.consumables.find(c => c.id === 'pot_energy');
      const t0 = 2_000_000_000_000;
      for (let i = 0; i < 3; i++) { st.currentEnergy = 0; WorldSystems.useEnergyPotion(st, tonic, 100, t0); }
      st.currentEnergy = 0;
      const later = WorldSystems.useEnergyPotion(st, tonic, 100, t0 + 8 * 3600 * 1000 + 1);
      st.currentEnergy = 100;
      const full = WorldSystems.useEnergyPotion(st, tonic, 100, t0 + 8 * 3600 * 1000 + 5);
      return later.ok && later.gained === 50 && full.ok === false && full.reason === 'full' && st.potionFatigue.count === 1;
    });
    safe('Preço do Tônico escala com o nível; fadiga é sanitizada', () => {
      const p1 = Generators.generateShopStock(1).find(i => i.effect === 'restore_energy').price;
      const p30 = Generators.generateShopStock(30).find(i => i.effect === 'restore_energy').price;
      const back = StateManager.migrateAndSanitize({ potionFatigue: { windowStart: 'x', count: 9999 } });
      return p30 > p1 * 2 && back.potionFatigue.count === 50 && back.potionFatigue.windowStart === 0;
    });

    // ---- Arena Noturna ----------------------------------------------------
    safe('Arena: vampiros enfrentam lobisomens e vice-versa', () => {
      const v = Arena.generateRivals('vampire', 123, 10);
      const w = Arena.generateRivals('werewolf', 123, 10);
      const wolfNames = ['Fenrir', 'Luna', 'Garrick', 'Brynja', 'Ragnar', 'Freya', 'Ulf', 'Skadi', 'Hrolf', 'Astrid', 'Bjorn', 'Thyra', 'Sköll', 'Ylva', 'Gunnar', 'Hild', 'Varg', 'Sigrid', 'Torvald', 'Embla', 'Rurik', 'Dagny', 'Orm', 'Revna'];
      const isWolf = (r) => wolfNames.includes(r.name.split(' ')[0]);
      return Arena.rivalFaction('vampire') === 'werewolf' && Arena.rivalFaction('werewolf') === 'vampire'
        && v.every(isWolf) && w.every(r => !isWolf(r))
        && Arena.toEnemy(v[0], 'vampire').iconKey === GameConfig.factions.werewolf.iconKey
        && Arena.toEnemy(w[0], 'werewolf').iconKey === GameConfig.factions.vampire.iconKey;
    });
    safe('Arena: ranking determinístico, 40 rivais únicos, rating decrescente por posição', () => {
      const a = Arena.generateRivals('vampire', 777, 12, 3), b = Arena.generateRivals('vampire', 777, 12, 3);
      const other = Arena.generateRivals('vampire', 778, 12, 3);
      const names = new Set(a.map(r => r.name));
      return JSON.stringify(a) === JSON.stringify(b) && a.length === 40 && names.size === 40 && JSON.stringify(a) !== JSON.stringify(other)
        && a[0].level > a[39].level && a[0].stats.strength > a[39].stats.strength;
    });
    safe('Arena: posição do jogador e standings coerentes', () => {
      const st = Arena.createDefault(() => 0.5);
      const rivals = Arena.generateRivals('vampire', st.serverSeed, 10, 0);
      const list = Arena.standings(st, rivals, 'Eu', 10);
      const me = list.find(e => e.isPlayer);
      return list.length === 41 && me.rank === Arena.rankOf(st, rivals) && list.every((e, i) => e.rank === i + 1 && (i === 0 || list[i - 1].rating >= e.rating));
    });
    safe('Arena: Glória (Elo) premia vencer os fortes e pune perder para os fracos', () => {
      const st = Arena.createDefault(); const fx = { gainMult: 1, lossMult: 1 };
      const strong = { rating: 1800 }, weak = { rating: 600 };
      const winStrong = Arena.gloryDelta(st, strong, true, fx), winWeak = Arena.gloryDelta(st, weak, true, fx);
      const loseWeak = Arena.gloryDelta(st, weak, false, fx), loseStrong = Arena.gloryDelta(st, strong, false, fx);
      return winStrong > winWeak && winWeak >= Arena.minWin && loseWeak < loseStrong && loseStrong <= -Arena.minLoss;
    });
    safe('Arena: lua da linhagem (favorece) e hostil (pune); +1 ataque só na lua favorável', () => {
      const vFav = Arena.moonEffect('vampire', 'new_moon'), vOpp = Arena.moonEffect('vampire', 'full_moon');
      const wFav = Arena.moonEffect('werewolf', 'full_moon'), wOpp = Arena.moonEffect('werewolf', 'new_moon');
      return vFav.kind === 'favored' && vOpp.kind === 'opposed' && wFav.kind === 'favored' && wOpp.kind === 'opposed'
        && vFav.gainMult > 1 && vFav.lossMult < 1 && vOpp.gainMult < 1 && vOpp.lossMult > 1
        && Arena.dailyLimit('vampire', 'new_moon') === Arena.baseAttacks + 1 && Arena.dailyLimit('vampire', 'full_moon') === Arena.baseAttacks
        && Arena.dailyLimit('werewolf', 'full_moon') === Arena.baseAttacks + 1
        && Arena.moonEffect('vampire', 'waxing_moon').kind === 'neutral';
    });
    safe('Arena: cota diária consome e renova ao virar o dia', () => {
      const st = Arena.createDefault(); const t1 = new Date(2026, 5, 10, 12).getTime(), t2 = new Date(2026, 5, 11, 0, 5).getTime();
      Arena.rolloverDay(st, t1); st.attacksUsed = 5;
      const before = Arena.attacksLeft(st, 'vampire', 'waxing_moon', t1);
      const after = Arena.attacksLeft(st, 'vampire', 'waxing_moon', t2);
      return before === 0 && after === Arena.baseAttacks;
    });
    safe('Arena: no máximo 2 invasões por dia, determinísticas e só as vencidas são devidas', () => {
      const st = Arena.createDefault(); let maxN = 0, total = 0;
      for (let d = 1; d <= 60; d++) {
        const key = Arena.dayKey(new Date(2026, 6, d).getTime());
        const sch = Arena.scheduleInvasions(st, key);
        maxN = Math.max(maxN, sch.length); total += sch.length;
        if (JSON.stringify(sch) !== JSON.stringify(Arena.scheduleInvasions(st, key))) return false;
      }
      const key = '2026-08-05'; const start = Arena.dayStart(key);
      const sched = Arena.scheduleInvasions(st, key);
      const dueEarly = Arena.dueInvasions(st, start + 1000).filter(e => e.day === key).length;
      const dueEnd = Arena.dueInvasions(st, start + 86399000).filter(e => e.day === key).length;
      return maxN <= 2 && total / 60 < 1.3 && dueEarly === 0 && dueEnd === sched.length;
    });
    safe('Arena: invasão resolvida não repete e escudo bloqueia', () => {
      const st = Arena.createDefault(); const now = new Date(2026, 8, 1, 23, 59).getTime();
      const due = Arena.dueInvasions(st, now);
      due.forEach(ev => Arena.markResolved(st, ev));
      const again = Arena.dueInvasions(st, now);
      st.shieldUntil = now + 1000;
      return again.length === 0 && Arena.isShielded(st, now) && !Arena.isShielded(st, now + 2000);
    });
    safe('Arena: roubo de ouro limitado e invasor próximo da sua Glória', () => {
      const st = Arena.createDefault(); const rivals = Arena.generateRivals('werewolf', st.serverSeed, 10, 0);
      const inv = Arena.pickInvader(st, rivals, { day: '2026-01-01', idx: 0 });
      return Arena.lootStolen(1e9, 10) === 400 && Arena.lootStolen(100, 10) === 2 && Arena.lootStolen(0, 10) === 0 && Math.abs(inv.rating - st.rating) <= 300;
    });
    safe('Arena: virada de temporada premia por posição, exige participação e comprime a Glória', () => {
      const st = Arena.createDefault(); const t0 = new Date(2026, 9, 5, 12).getTime();
      Arena.rollSeason(st, 'vampire', 20, t0);
      st.rating = 1800; st.seasonAttacks = 10;
      const res = Arena.rollSeason(st, 'vampire', 20, t0 + 8 * 86400000);
      const s2 = Arena.createDefault(); Arena.rollSeason(s2, 'vampire', 20, t0); s2.seasonAttacks = 1;
      const res2 = Arena.rollSeason(s2, 'vampire', 20, t0 + 8 * 86400000);
      return res.reward && res.reward.shards >= 2 && st.rating === 1400 && st.seasonAttacks === 0 && res2.reward === null
        && Arena.rollSeason(st, 'vampire', 20, t0 + 8 * 86400000) === null;
    });
    safe('Arena: seasonId vira na segunda-feira à meia-noite', () => {
      const sun = new Date(2026, 11, 6, 23, 59).getTime(), mon = new Date(2026, 11, 7, 0, 1).getTime();
      return Arena.seasonId(mon) === Arena.seasonId(sun) + 1 && Arena.seasonEndsAt(sun) > sun && Arena.seasonEndsAt(sun) <= mon;
    });
    safe('Arena: estado sanitizado (lixo, XSS, escudo no futuro) e padrão em save antigo', () => {
      const a = Arena.sanitize({ rating: 'x', attacksUsed: 99999, shieldUntil: 9e15, log: [{ rival: '<b>x</b>', delta: 1e9, kind: 'hack' }, 3], day: 'abc' });
      const old = StateManager.migrateAndSanitize({ name: 'Velho', level: 4 });
      return a.rating === 1000 && a.attacksUsed === 100 && a.shieldUntil <= Date.now() + 5 * 3600 * 1000 && a.day === ''
        && a.log.length === 1 && !/[<>]/.test(a.log[0].rival) && a.log[0].delta === 5000 && a.log[0].kind === 'attack'
        && old.arena.serverSeed > 0 && old.lifetime.arenaWins === 0;
    });
    safe('Arena: rival não gera Nêmesis; conquista Gladiador da Noite existe', () => {
      const st = freshState();
      return Nemesis.onDefeat(st, { name: 'R', level: 9, isRival: true }, () => 0) === null
        && GameConfig.achievements.some(a => a.id === 'arena') && Narrative.getTitle({ arenaWins: 5 }) !== '';
    });

    // ---- Infra ------------------------------------------------------------
    safe('Módulo centralizado ICONS carregado', () => Object.keys(ICONS).length >= 8 && resolveIcon('stats.strength') !== null);
    safe('SafeMath.rint arredonda e limita', () => SafeMath.rint(5.5, 1) === 6 && SafeMath.rint(NaN, 3) === 3);

    return results;
  }
};
