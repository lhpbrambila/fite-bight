/**
 * ============================================================================
 * COMBAT.JS — COMBATE TÁTICO V5
 * ============================================================================
 * Correções em relação à V4:
 *  - Vitória = inimigo morto com o jogador vivo; no limite de turnos vence quem tem MAIOR % de HP
 *    (e a recompensa é reduzida). Antes comparava HP absoluto.
 *  - Frenesi Lunar vale para ataques básicos E habilidades, e não perde um turno ao ser lançado.
 *  - Habilidades podem causar crítico (exceto contra Carapaça de Obsidiana) e ignoram parte da armadura.
 *  - Mitigação por razão (Formulas.mitigate) em vez de subtração fixa.
 *  - Espelho Sombrio só reflete se o inimigo sobreviveu ao golpe (sem "empate" de mortes).
 *  - RNG injetável: simulações e testes reproduzíveis.
 *  - Devolve `frames` estruturados (texto + HP) para o replay animado.
 */
import { GameConfig } from './config.js';
import { Formulas } from './formulas.js';
import { Generators } from './generators.js';
import { WorldSystems } from './systems.js';
import { Narrative } from './narrative.js';
import { SafeMath, escapeHtml } from './utils.js';
import { iconHTML } from './icons.js';

const fmt = (n) => SafeMath.formatNumber(n);
const TIMEOUT_REWARD_MULT = 0.6;

export const CombatEngine = {
  simulateBattle(playerState, enemy, opts = {}) {
    const rng = opts.rng || Math.random;
    const withLore = opts.lore !== false;

    const pEff = Formulas.getEffectiveStats(playerState);
    const pProfile = Formulas.getCombatProfile(pEff, playerState.level, playerState);
    const eProfile = Formulas.getCombatProfile(enemy.stats, enemy.level);
    const pMult = Formulas.getPrestigeMultipliers(playerState);
    const moon = WorldSystems.getCurrentMoonPhase(opts.nowMs);
    const activeRunes = WorldSystems.getActiveRuneIds(playerState);

    const activeChallenge = playerState.challenges?.active;
    const noHeal = activeChallenge === 'blood_thirst';
    const isEclipse = activeChallenge === 'eternal_eclipse';

    // Lua: +30% de dano só para Lobisomens; +30% de dreno/sangramento só para Vampiros.
    const isFullMoon = moon.id === 'full_moon';
    const moonDmgMult = moon.dmgMult * ((isFullMoon && playerState.faction === 'werewolf') ? 1.30 : 1.0);
    const moonVampMult = (isFullMoon && playerState.faction === 'vampire') ? 1.30 : 1.0;

    const abyssRuneCount = activeRunes.filter(r => r === 'rune_abyss').length;
    const bossRuneMult = (enemy.isBoss && abyssRuneCount > 0) ? (1 + 0.25 * abyssRuneCount) : 1.0;
    const crimsonRuneCount = activeRunes.filter(r => r === 'rune_crimson').length;

    let pHp = SafeMath.int(playerState.currentHp, 1, pProfile.maxHp);
    let eHp = eProfile.maxHp;

    const rawSkills = GameConfig.skills[playerState.faction] || GameConfig.skills.vampire;
    const skills = rawSkills.map(sk => ({
      ...sk,
      effectiveCd: Math.max(2, sk.cooldown - pMult.cdReduction),
      currentCd: 0
    }));

    let enemyBleedTurns = 0;
    let enemyBleedDmg = 0;
    let frenzyTurns = 0;
    let skipFrenzyTick = false;
    let critsLanded = 0;

    const pName = escapeHtml(playerState.name);
    const eName = escapeHtml(enemy.name);
    const frames = [];
    const push = (html, kind = 'info') => frames.push({ html, kind, pHp: Math.max(0, Math.floor(pHp)), eHp: Math.max(0, Math.floor(eHp)) });

    const tag = (enemy.isBoss || enemy.isNemesis || enemy.isRival)
      ? `${iconHTML('combat.boss', { size: 'xs', tone: 'gold' })}<strong>[${escapeHtml(enemy.tier)}]</strong> `
      : `${iconHTML('nav.hunt', { size: 'xs' })}`;
    push(`${tag}<strong>${pName}</strong> (HP ${fmt(pHp)}) vs <strong>${eName}</strong> (HP ${fmt(eHp)})`, (enemy.isBoss || enemy.isNemesis || enemy.isRival) ? 'boss' : 'info');

    if (withLore && enemy.isRival) {
      Narrative.arenaIntro(enemy, playerState.faction, rng).forEach(line => push(`<span class="log-lore">${escapeHtml(line)}</span>`, 'lore'));
    }

    if (withLore && enemy.isNemesis) {
      Narrative.nemesisIntro(enemy, rng).forEach(line => push(`<span class="log-lore">${escapeHtml(line)}</span>`, 'lore'));
    }
    if (withLore && enemy.isBoss) {
      Narrative.bossIntro(enemy, rng).forEach(line => push(`<span class="log-lore">${escapeHtml(line)}</span>`, 'lore'));
    }
    if (enemy.mechanic) {
      push(`<span class="log-bleed">${iconHTML('combat.warning', { size: 'xs', tone: 'amber' })}Mecânica: ${escapeHtml(enemy.mechanic.name)} — ${escapeHtml(enemy.mechanic.desc)}</span>`, 'info');
    }

    const critLabel = (isCrit) => (isCrit ? ' <span class="log-crit">[CRÍTICO!]</span>' : '');

    /** Um golpe: esquiva (opcional), rolagem de dano, crítico (opcional) e mitigação por armadura. */
    const rollHit = ({ atk, def, mult = 1, base = 1, allowCrit = true, pierce = 0, canDodge = true }) => {
      if (canDodge && rng() < def.dodgeChance) return { dodged: true, damage: 0, isCrit: false };
      let raw = (atk.minDmg + Math.floor(rng() * (atk.maxDmg - atk.minDmg + 1))) * mult * base;
      const isCrit = allowCrit && rng() < atk.critChance;
      if (isCrit) raw *= (atk.critDamageMult || 1.65);
      return { dodged: false, damage: Formulas.mitigate(raw, def.armor * (1 - pierce)), isCrit };
    };

    const onPlayerCrit = () => {
      critsLanded++;
      if (crimsonRuneCount > 0) {
        skills.forEach(s => { if (s.currentCd > 0) s.currentCd--; });
        if (!noHeal) {
          const runeHeal = SafeMath.int(pProfile.maxHp * 0.08 * crimsonRuneCount, 1);
          pHp = Math.min(pProfile.maxHp, pHp + runeHeal);
          push(`<span class="log-skill">${iconHTML('combat.bleed', { size: 'xs', tone: 'hp' })}Runa Sanguínea: +${fmt(runeHeal)} HP e -1 recarga!</span>`, 'heal');
        }
      }
    };

    let turn = 1;
    const maxTurns = enemy.isBoss ? 28 : 20;

    while (pHp > 0 && eHp > 0 && turn <= maxTurns) {
      // 1. Sangramento no início do turno
      if (enemyBleedTurns > 0) {
        const bleedHit = SafeMath.int(enemyBleedDmg * moonVampMult, 1);
        eHp = Math.max(0, eHp - bleedHit);
        enemyBleedTurns--;
        push(`<span class="log-bleed">${iconHTML('combat.bleed', { size: 'xs', tone: 'hp' })}T${turn}: ${eName} sofre ${fmt(bleedHit)} de Sangramento.</span>`, 'bleed');
        if (eHp <= 0) break;
      }

      // 2. Turno do jogador
      const frenzyMult = frenzyTurns > 0 ? 1.45 : 1.0;
      const dmgMult = frenzyMult * moonDmgMult * bossRuneMult;
      const allowCrit = enemy.mechanic?.id !== 'obsidian_shell';
      const skill = this.pickSkill(skills, frenzyTurns);
      let dealt = 0;

      if (skill) {
        skill.currentCd = skill.effectiveCd;
        const res = this.executePlayerSkill({
          skill, pEff, pProfile, eProfile, dmgMult, vampMult: moonVampMult, noHeal, allowCrit, rollHit
        });
        dealt = res.damage;
        eHp = Math.max(0, eHp - res.damage);
        pHp = Math.min(pProfile.maxHp, pHp + res.heal);
        if (res.bleedTurns > 0) { enemyBleedTurns = res.bleedTurns; enemyBleedDmg = res.bleedDmg; }
        if (res.frenzyTurns > 0) { frenzyTurns = res.frenzyTurns; skipFrenzyTick = true; }
        push(`<span class="log-skill">${iconHTML('combat.skill', { size: 'xs', tone: 'soul' })}T${turn}: ${res.text(pName, eName)} (HP alvo: ${fmt(eHp)})</span>`, res.isCrit ? 'crit' : 'skill');
        if (res.isCrit) onPlayerCrit();
      } else {
        const hit = rollHit({ atk: pProfile, def: eProfile, mult: dmgMult, allowCrit });
        if (hit.dodged) {
          push(`T${turn}: <span class="log-dodge">${eName} esquivou do golpe de ${pName}!</span>`, 'dodge-e');
        } else {
          dealt = hit.damage;
          eHp = Math.max(0, eHp - hit.damage);
          push(`T${turn}: ${pName} causou <strong>${fmt(hit.damage)}</strong> de dano em ${eName}${critLabel(hit.isCrit)} (HP alvo: ${fmt(eHp)})`, hit.isCrit ? 'crit' : 'hit');
          if (hit.isCrit) onPlayerCrit();
        }
      }

      // Espelho Sombrio: só reflete se o inimigo sobreviveu ao golpe.
      if (enemy.mechanic?.id === 'dark_mirror' && dealt > 0 && eHp > 0) {
        const reflected = SafeMath.int(dealt * 0.18, 1);
        pHp = Math.max(0, pHp - reflected);
        push(`<span class="log-bleed">${iconHTML('combat.mirror', { size: 'xs', tone: 'soul' })}Espelho Sombrio refletiu ${fmt(reflected)} de dano!</span>`, 'mirror');
      }

      skills.forEach(s => { if (s.currentCd > 0) s.currentCd--; });
      if (frenzyTurns > 0 && !skipFrenzyTick) frenzyTurns--;
      skipFrenzyTick = false;

      if (eHp <= 0 || pHp <= 0) break;

      // 3. Turno do inimigo
      const enemyDmgMult = isEclipse ? 1.35 : 1.0;
      const eHit = rollHit({ atk: eProfile, def: pProfile, mult: enemyDmgMult });
      if (eHit.dodged) {
        push(`T${turn}: <span class="log-dodge">${pName} esquivou do golpe de ${eName}!</span> (Seu HP: ${fmt(pHp)})`, 'dodge-p');
      } else {
        pHp = Math.max(0, pHp - eHit.damage);
        push(`T${turn}: ${eName} causou <strong>${fmt(eHit.damage)}</strong> de dano em ${pName}${critLabel(eHit.isCrit)} (Seu HP: ${fmt(pHp)})`, eHit.isCrit ? 'e-crit' : 'e-hit');
      }

      // Sanguessuga Abissal
      if (enemy.mechanic?.id === 'soul_leech' && pHp > 0) {
        const drain = SafeMath.int(pProfile.maxHp * 0.025, 1);
        pHp = Math.max(0, pHp - drain);
        eHp = Math.min(eProfile.maxHp, eHp + Math.floor(drain / 3));
        push(`<span class="log-bleed">${iconHTML('factions.vampire', { size: 'xs', tone: 'crimson' })}Sanguessuga Abissal drenou ${fmt(drain)} HP!</span>`, 'leech');
      }

      turn++;
    }

    // ---- Resultado -------------------------------------------------------
    let won;
    let timedOut = false;
    if (eHp <= 0 && pHp > 0) {
      won = true;
    } else if (pHp <= 0) {
      won = false;
    } else {
      // Limite de turnos: vence quem estiver com maior porcentagem de vida.
      timedOut = true;
      won = (pHp / pProfile.maxHp) > (eHp / eProfile.maxHp);
      push(`<span class="log-lore">O combate se arrasta por ${maxTurns} turnos; ambos recuam, exaustos.</span>`, 'info');
    }

    let rewardGold = 0;
    let rewardXp = 0;
    let rewardScrap = 0;
    let droppedItem = null;

    if (won) {
      const tierMult = (enemy.isBoss ? 3.2 : (enemy.isAbyss ? 1.2 : 1.0)) * (timedOut ? TIMEOUT_REWARD_MULT : 1.0);
      rewardGold = SafeMath.int((16 + enemy.level * 12 + rng() * 10) * tierMult * pMult.goldMult, 5);
      rewardXp = SafeMath.int((14 + enemy.level * 10) * tierMult * pMult.xpMult * moon.xpMult, 5);
      if (enemy.isAbyss) {
        rewardScrap = SafeMath.int((2 + Math.floor(enemy.level * 0.6)) * (timedOut ? TIMEOUT_REWARD_MULT : 1.0), 1);
      }

      const scrapSnippet = rewardScrap > 0
        ? ` • +${rewardScrap} ${iconHTML('currency.scrap', { size: 'xs', tone: 'amber' })}`
        : '';
      const verdict = timedOut ? 'Vitória por vantagem' : 'Vitória';
      push(`<span class="log-win">${iconHTML('combat.win', { size: 'xs', tone: 'gold' })}${verdict}! +${fmt(rewardGold)} Ouro • +${fmt(rewardXp)} XP${scrapSnippet}.</span>`, 'win');

      if (withLore) {
        const bossLine = enemy.isBoss ? Narrative.bossDefeat(enemy, rng) : null;
        if (bossLine) push(`<span class="log-lore">${escapeHtml(bossLine)}</span>`, 'lore');
        else if (rng() < 0.35) push(`<span class="log-lore">${escapeHtml(Narrative.winFlavor(rng))}</span>`, 'lore');
      }

      const baseDrop = enemy.isBoss ? 0.85 : Math.min(0.65, 0.26 + pMult.dropBonus);
      const dropChance = Math.min(0.95, baseDrop * moon.dropMult);

      if (rng() < dropChance) {
        const forcedRarity = enemy.isBoss ? GameConfig.rarities.rare : null;
        droppedItem = Generators.generateEquipment(enemy.level, forcedRarity, pMult.dropBonus);
        const itemIconKey = droppedItem.iconKey || `items.${droppedItem.slot}`;
        push(`<span class="log-drop">${iconHTML('combat.drop', { size: 'xs', tone: 'soul' })}Drop: ${iconHTML(itemIconKey, { size: 'xs' })}${escapeHtml(droppedItem.name)} (${escapeHtml(droppedItem.rarityName)})!</span>`, 'drop');
      }
    } else {
      rewardXp = SafeMath.int(Math.max(2, enemy.level * 2) * pMult.xpMult, 2);
      pHp = Math.max(1, pHp);
      push(`<span class="log-lose">${iconHTML('combat.lose', { size: 'xs', tone: 'muted' })}Derrota! Você recuou ferido (+${rewardXp} XP).</span>`, 'lose');
      if (withLore) push(`<span class="log-lore">${escapeHtml(Narrative.loseFlavor(rng))}</span>`, 'lore');
    }

    const logs = frames.map(f => f.html);
    return {
      won, timedOut, remainingHp: pHp, rewardGold, rewardXp, rewardScrap, droppedItem,
      critsLanded, logs, frames, playerMaxHp: pProfile.maxHp, enemyMaxHp: eProfile.maxHp
    };
  },

  /** Primeira habilidade pronta; não relança o Frenesi enquanto ele já está ativo. */
  pickSkill(skills, frenzyTurns) {
    return skills.find(s => s.currentCd === 0 && !(s.id === 'lunar_frenzy' && frenzyTurns > 0)) || null;
  },

  executePlayerSkill({ skill, pEff, pProfile, eProfile, dmgMult, vampMult, noHeal, allowCrit, rollHit }) {
    const pierce = GameConfig.curves.skillArmorPierce;
    const hit = (base) => rollHit({ atk: pProfile, def: eProfile, mult: dmgMult, base, allowCrit, pierce, canDodge: false });
    const crit = (h) => (h.isCrit ? ' <span class="log-crit">[CRÍTICO!]</span>' : '');

    if (skill.id === 'crimson_bite') {
      const h = hit(1.5);
      const heal = noHeal ? 0 : Math.max(1, Math.floor(h.damage * 0.45 * vampMult));
      const healText = noHeal ? ' (cura bloqueada!)' : ` e drenando <strong>+${fmt(heal)} HP</strong>`;
      return {
        damage: h.damage, heal, bleedTurns: 0, bleedDmg: 0, frenzyTurns: 0, isCrit: h.isCrit,
        text: (p) => `${p} usou <strong>${skill.name}</strong> causando <strong>${fmt(h.damage)}</strong>${crit(h)}${healText}!`
      };
    }

    if (skill.id === 'hemorrhage') {
      const h = hit(0.8);
      const bleedDmg = Math.max(2, Math.floor(pEff.strength * 0.45 * vampMult));
      return {
        damage: h.damage, heal: 0, bleedTurns: 3, bleedDmg, frenzyTurns: 0, isCrit: h.isCrit,
        text: (p, e) => `${p} lançou <strong>${skill.name}</strong>${crit(h)}! ${e} sangrará ${fmt(bleedDmg)}/turno por 3 turnos.`
      };
    }

    if (skill.id === 'lunar_frenzy') {
      const h = hit(1.0);
      return {
        damage: h.damage, heal: 0, bleedTurns: 0, bleedDmg: 0, frenzyTurns: 3, isCrit: h.isCrit,
        text: (p) => `${p} ativou <strong>${skill.name}</strong> (+45% dano por 3 turnos) e golpeou por <strong>${fmt(h.damage)}</strong>${crit(h)}!`
      };
    }

    // rending_claws (e qualquer outra habilidade de golpe brutal)
    const h = hit(1.65);
    const bleedDmg = Math.max(2, Math.floor(pEff.strength * 0.35));
    return {
      damage: h.damage, heal: 0, bleedTurns: 2, bleedDmg, frenzyTurns: 0, isCrit: h.isCrit,
      text: (p) => `${p} desferiu <strong>${skill.name}</strong> por <strong>${fmt(h.damage)}</strong>${crit(h)} + Sangramento (${fmt(bleedDmg)}/turno)!`
    };
  }
};
