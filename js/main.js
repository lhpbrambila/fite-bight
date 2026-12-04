/**
 * ============================================================================
 * MAIN.JS — ORQUESTRAÇÃO DO JOGO (V5)
 * ============================================================================
 * Princípios desta versão:
 *  - O jogo NUNCA espera a nuvem: boot imediato, Supabase inicia em segundo plano.
 *  - bootGame é idempotente (login/import em aparelho novo funcionam).
 *  - Nenhuma sobrescrita silenciosa entre save local e nuvem (ver sync.js).
 *  - O tick de 1s só atualiza números; listas são redesenhadas por evento.
 */
import { GameConfig } from './config.js';
import { Formulas } from './formulas.js';
import { Generators } from './generators.js';
import { WorldSystems } from './systems.js';
import { AbyssEngine } from './abyss.js';
import { CombatEngine } from './combat.js';
import { StateManager } from './state.js';
import { Diagnostics } from './tests.js';
import { UI } from './ui.js';
import { SafeMath, escapeHtml } from './utils.js';
import { CloudSync } from './supabase.js';
import { Narrative } from './narrative.js';
import { Nemesis } from './nemesis.js';
import { Hall } from './hall.js';
import { Arena } from './arena.js';
import { FX } from './fx.js';
import { decideSync, detectDrift, summarizeSave, SYNC_REASON_TEXT } from './sync.js';

const Game = {
  huntTargets: [],
  currentBoss: null,
  booted: false,
  tickTimer: null,
  ticks: 0,
  tickErrors: 0,
  notified: { work: false, expKey: null },
  reconciling: false,
  lastDriftCheck: 0
};
let callbacks = null;

// ============================================================================
// UTILITÁRIOS DE ESTADO
// ============================================================================
function refreshUI() { UI.renderAll(); }

function clampResources() {
  const s = StateManager.state;
  const profile = Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s);
  s.currentHp = Math.min(profile.maxHp, Math.max(1, Math.floor(s.currentHp)));
  s.currentEnergy = Math.min(Formulas.getMaxEnergy(s), s.currentEnergy);
}

function grantXp(amount) {
  const s = StateManager.state;
  s.xp += SafeMath.int(amount, 0);
  let gained = 0;
  while (s.xp >= Formulas.xpToNextLevel(s.level)) {
    s.xp -= Formulas.xpToNextLevel(s.level);
    s.level += 1;
    gained++;
  }
  if (gained > 0) {
    const profile = Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s);
    s.currentHp = profile.maxHp;
    s.currentEnergy = Formulas.getMaxEnergy(s);
    Game.huntTargets = Generators.generateHuntTargets(s.level);
    UI.triggerPulse('ui-name');
  }
  return { gained, level: s.level };
}

function addGold(amount) {
  const s = StateManager.state;
  s.gold += amount;
  s.lifetime.totalGoldEarned += amount;
}

function checkAchievements() {
  const s = StateManager.state;
  const now = Formulas.getAchievementTiers(s.lifetime);
  const prev = s.flags.achTiers;
  if (!prev) { s.flags.achTiers = now; return; }
  GameConfig.achievements.forEach(ach => {
    if (now[ach.id] > (prev[ach.id] || 0)) {
      const title = Narrative.getAchievementTitle(ach.id, now[ach.id]);
      UI.showToast(`Conquista: ${ach.name} — Tier ${now[ach.id]}${title ? ` • «${title}»` : ''}`);
      FX.play('levelup');
    }
  });
  s.flags.achTiers = now;
}

function findInvIdx(uid) {
  return StateManager.state.inventory.findIndex(i => i.uid === uid);
}

function releaseRunes(item) {
  const runes = WorldSystems.extractRunes(item);
  if (runes.length) StateManager.state.runes.push(...runes);
  return runes.length;
}

function cloudErrorText(e) {
  const m = String(e?.message || e || '');
  if (/invalid login credentials/i.test(m)) return 'E-mail ou senha incorretos.';
  if (/email not confirmed/i.test(m)) return 'Confirme seu e-mail antes de entrar.';
  if (/rate limit|too many/i.test(m)) return 'Muitas tentativas. Aguarde um pouco.';
  if (/already registered|already been registered/i.test(m)) return 'Este e-mail já tem conta. Use "Entrar".';
  if (/password/i.test(m) && /6/.test(m)) return 'A senha precisa ter ao menos 6 caracteres.';
  if (/failed to fetch|network/i.test(m)) return 'Sem conexão com a nuvem.';
  return m || 'Erro desconhecido.';
}

// ============================================================================
// COMBATE
// ============================================================================
function appendFrame(res, html, kind = 'info') {
  const last = res.frames[res.frames.length - 1] || { pHp: 0, eHp: 0 };
  res.frames.push({ html, kind, pHp: last.pHp, eHp: last.eHp });
  res.logs.push(html);
}

const safeNem = (n) => ({ ...n, name: escapeHtml(n.name), epithet: escapeHtml(n.epithet) });

function applyArenaAttack(res, enemy) {
  const s = StateManager.state;
  const phase = WorldSystems.getCurrentMoonPhase();
  const fx = Arena.moonEffect(s.faction, phase.id);
  const rivals = Arena.currentRivals(s);
  const rival = rivals.find(r => r.id === enemy.id) || { rating: s.arena.rating };
  const delta = Arena.gloryDelta(s.arena, rival, res.won, fx, 'attack');
  Arena.applyGlory(s.arena, delta);
  if (res.won) s.lifetime.arenaWins += 1;
  const rank = Arena.rankOf(s.arena, rivals);
  s.arena.bestRank = s.arena.bestRank ? Math.min(s.arena.bestRank, rank) : rank;
  Arena.pushLog(s.arena, { t: Date.now(), kind: 'attack', rival: enemy.name, won: res.won, delta, gold: res.won ? res.rewardGold : 0, moon: phase.name });
  res.arenaDelta = delta;
  const line = res.won ? Narrative.arenaWin(enemy) : Narrative.arenaLose(enemy);
  appendFrame(res, `<span class="log-lore">${escapeHtml(line)}</span>`, 'lore');
  appendFrame(res, `<span class="${res.won ? 'log-win' : 'log-lose'}">Glória ${delta >= 0 ? '+' : ''}${delta} • Posição #${rank} (${escapeHtml(phase.name)})</span>`, res.won ? 'win' : 'lose');
}

function executeSingleBattle(enemy, { milestoneBoss = false, abyss = false } = {}) {
  const s = StateManager.state;
  const res = CombatEngine.simulateBattle(s, enemy);
  s.currentHp = res.remainingHp;
  s.lifetime.critsLanded += res.critsLanded;
  s.quests.forEach(q => { if (q.type === 'crits') q.progress += res.critsLanded; });
  res.levelUps = 0;
  res.bagFull = false;

  if (res.won) {
    addGold(res.rewardGold);
    s.lifetime.totalKills += 1;
    s.materials.scrap += res.rewardScrap;
    res.levelUps += grantXp(res.rewardXp).gained;
    s.quests.forEach(q => { if (q.type === 'kills') q.progress += 1; });

    if (res.droppedItem) {
      const r = WorldSystems.addToBag(s, res.droppedItem);
      if (!r.stored) {
        res.bagFull = true;
        appendFrame(res, `<span class="log-lore">Bolsa cheia: ${escapeHtml(res.droppedItem.name)} foi sucatado (+${r.scrap} Sucata Arcana).</span>`, 'info');
      }
    }

    if (enemy.isNemesis && s.nemesis) {
      const nem = s.nemesis;
      const bonus = Nemesis.victoryBonus(nem, enemy.level);
      const extraGold = res.rewardGold * (bonus.goldMult - 1);
      addGold(extraGold);
      s.materials.scrap += bonus.scrap;
      s.materials.lunarShards += bonus.shards;
      const r = WorldSystems.addToBag(s, bonus.item);
      s.lifetime.nemesisSlain += 1;
      s.nemesis = null;
      res.nemesisEvent = { type: 'slain' };
      appendFrame(res, `<span class="log-lore">${escapeHtml(Narrative.nemesisSlain(nem))}</span>`, 'lore');
      appendFrame(res, `<span class="log-drop">Espólios do Nêmesis: +${SafeMath.formatNumber(extraGold)} Ouro, +${bonus.scrap} Sucata, +${bonus.shards} Frag. Lunares e ${escapeHtml(bonus.item.name)} (${escapeHtml(bonus.item.rarityName)})${r.stored ? '' : ' — sucatado (Bolsa cheia)'}!</span>`, 'drop');
    }

    if (milestoneBoss) {
      s.bossesDefeated += 1;
      Game.currentBoss = Generators.generateMilestoneBoss(s.bossesDefeated);
    }

    if (abyss) {
      if (enemy.speciesId) s.bestiary[enemy.speciesId] = (s.bestiary[enemy.speciesId] || 0) + 1;
      res.progressed = WorldSystems.applyAbyssVictory(s.abyss, enemy.floor);
      s.lifetime.maxAbyssFloor = Math.max(s.lifetime.maxAbyssFloor, Formulas.getClearedFloors(s));
      if (res.progressed) {
        const z0 = AbyssEngine.getZone(enemy.floor);
        const z1 = AbyssEngine.getZone(enemy.floor + 1);
        if (z0.name !== z1.name) appendFrame(res, `<span class="log-lore">Você desce mais fundo: <strong>${escapeHtml(z1.name)}</strong>. ${escapeHtml(z1.lore)}</span>`, 'lore');
      }
    }
  } else {
    res.levelUps += grantXp(res.rewardXp).gained;
    if (!abyss && !milestoneBoss) {
      const ev = Nemesis.onDefeat(s, enemy);
      if (ev) {
        res.nemesisEvent = ev;
        appendFrame(res, `<span class="log-bleed">${ev.type === 'born' ? Narrative.nemesisBorn(safeNem(ev.nemesis)) : Narrative.nemesisGrew(safeNem(ev.nemesis))}</span>`, 'lore');
      }
    }
  }

  if (enemy.isRival) applyArenaAttack(res, enemy);

  if (res.levelUps > 0) {
    appendFrame(res, `<span class="log-win">${escapeHtml(Narrative.levelUpLine(s.level))}</span>`, 'levelup');
  }
  return res;
}

function afterBattle(res) {
  FX.play(res.won ? 'win' : 'lose');
  if (res.won) FX.vibrate(40); else FX.vibrate([60, 40, 90]);
  if (res.droppedItem && !res.bagFull) setTimeout(() => FX.play('drop'), 220);
  if (res.nemesisEvent?.type === 'born') { UI.showToast('Um Nêmesis nasceu! Veja na aba Combate.'); FX.play('boss'); }
  if (res.nemesisEvent?.type === 'slain') UI.showToast('Nêmesis derrotado! Espólios coletados.');
  if (res.levelUps > 0) {
    UI.showToast(`Nível ${StateManager.state.level}! HP e Energia restaurados.`);
    setTimeout(() => FX.play('levelup'), 350);
  }
  checkAchievements();
}

/** Executa uma batalha com replay animado. Retorna false se não pôde começar. */
function startBattle(enemy, opts, preFn) {
  if (UI.isCombatBusy()) { UI.showToast('Combate em andamento — toque em "Pular" para encerrar.'); return false; }
  UI.freezeHeader(); // evita "spoiler": o cabeçalho só muda quando o replay termina
  if (preFn) preFn();
  const res = executeSingleBattle(enemy, opts);
  StateManager.save();
  UI.presentBattle(res, {
    playerName: StateManager.state.name,
    enemyName: enemy.name,
    isBoss: Boolean(enemy.isBoss),
    playerMaxHp: res.playerMaxHp,
    enemyMaxHp: res.enemyMaxHp
  }, () => {
    UI.unfreezeHeader();
    afterBattle(res);
    refreshUI();
  });
  return true;
}

// ============================================================================
// TEMPO: TICK, OFFLINE, NOTIFICAÇÕES
// ============================================================================
function processOfflineProgress() {
  const s = StateManager.state;
  const now = Date.now();
  const rawElapsedSec = Math.max(0, Math.floor((now - s.lastTickTime) / 1000));
  s.lastTickTime = now;
  if (rawElapsedSec < 60) return false;

  const capped = rawElapsedSec > GameConfig.maxOfflineSeconds;
  const offlineSec = Math.min(rawElapsedSec, GameConfig.maxOfflineSeconds);
  const passiveGold = SafeMath.int((offlineSec / 3600) * Formulas.getPassiveGoldPerHour(s), 0);

  const profile = Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s);
  const maxEnergy = Formulas.getMaxEnergy(s);
  s.currentHp = Math.min(profile.maxHp, s.currentHp + profile.maxHp * Formulas.getHpRegenPctPerMin(s) * (offlineSec / 60));
  s.currentEnergy = Math.min(maxEnergy, s.currentEnergy + GameConfig.curves.energyRegenPerMin * (offlineSec / 60));
  if (passiveGold > 0) addGold(passiveGold);

  const work = s.activity.type === 'working' ? Formulas.calculateWorkAccrued(s, now) : null;
  const exp = s.expedition;
  const expReady = Boolean(exp && (now - exp.startTime) / 1000 >= exp.durationSec);

  const chron = Narrative.offlineChronicle({
    state: s, offlineSec, passiveGold, capped,
    workFinished: Boolean(work?.isFinished), expeditionReady: expReady,
    moon: WorldSystems.getCurrentMoonPhase(now)
  });
  if (chron.rewards.gold > 0) addGold(chron.rewards.gold);
  s.materials.scrap += chron.rewards.scrap;
  s.materials.lunarShards += chron.rewards.shards;

  UI.showOfflineModal(chron.html);
  StateManager.save();
  return true;
}

function tickLoop() {
  const s = StateManager.state;
  if (!s?.created) return;
  const now = Date.now();
  const rawDt = (now - s.lastTickTime) / 1000;

  if (rawDt < 0) { s.lastTickTime = now; return; }              // relógio do aparelho voltou
  if (rawDt > GameConfig.curves.maxTickGapSec) {                // aba suspensa / aparelho dormiu
    processOfflineProgress();
    processArena(Date.now());
    return;
  }
  s.lastTickTime = now;

  const profile = Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s);
  const maxEnergy = Formulas.getMaxEnergy(s);
  s.currentHp = Math.min(profile.maxHp, s.currentHp + (profile.maxHp * Formulas.getHpRegenPctPerMin(s) * (rawDt / 60)));
  s.currentEnergy = Math.min(maxEnergy, s.currentEnergy + (GameConfig.curves.energyRegenPerMin * (rawDt / 60)));

  const passivePerSec = Formulas.getPassiveGoldPerHour(s) / 3600;
  if (passivePerSec > 0) addGold(passivePerSec * rawDt);

  notifyTimers(now);
  if (Game.ticks % 30 === 0) processArena(now);

  Game.ticks++;
  if (Game.ticks % 10 === 0) StateManager.save();
}

/** Vira dia/temporada e resolve invasões ao covil (poucas por dia, com escudo após derrota). */
function processArena(now = Date.now()) {
  const s = StateManager.state;
  if (!s?.created) return;
  const a = s.arena;
  let changed = Arena.rolloverDay(a, now);

  const season = Arena.rollSeason(a, s.faction, s.level, now);
  if (season) {
    changed = true;
    if (season.reward) {
      const r = season.reward;
      s.materials.lunarShards += r.shards;
      s.materials.scrap += r.scrap;
      addGold(r.gold);
      UI.showToast(`Temporada da Arena encerrada: posição #${season.rank}! +${r.shards} Frag. Lunares, +${r.scrap} Sucata, +${SafeMath.formatNumber(r.gold)} Ouro.`);
      FX.play('levelup');
    } else {
      UI.showToast(`Temporada da Arena encerrada: posição #${season.rank}. (Faça ${Arena.minSeasonAttacks}+ ataques para receber recompensa.)`);
    }
  }

  if (s.level < Arena.minLevel) {
    Arena.skipAllPast(a, now);
  } else {
    const due = Arena.dueInvasions(a, now);
    if (due.length) {
      const rivals = Arena.currentRivals(s, now);
      const maxHpOf = (st) => Formulas.getCombatProfile(Formulas.getEffectiveStats(st), st.level, st).maxHp;
      let won = 0, lost = 0, sum = 0;
      for (const ev of due) {
        if (Arena.isShielded(a, ev.at)) { Arena.markResolved(a, ev); continue; }
        const inv = Arena.pickInvader(a, rivals, ev);
        const clone = JSON.parse(JSON.stringify(s));
        clone.currentHp = maxHpOf(clone);
        const res = CombatEngine.simulateBattle(clone, Arena.toEnemy(inv, s.faction), { lore: false, nowMs: ev.at });
        const phase = WorldSystems.getCurrentMoonPhase(ev.at);
        const fx = Arena.moonEffect(s.faction, phase.id);
        const delta = Arena.gloryDelta(a, inv, res.won, fx, 'defense');
        Arena.applyGlory(a, delta);
        let goldDelta;
        if (res.won) { goldDelta = Arena.defenseReward(s.level); addGold(goldDelta); won++; }
        else { goldDelta = -Arena.lootStolen(s.gold, s.level); s.gold = Math.max(0, s.gold + goldDelta); a.shieldUntil = ev.at + Arena.shieldHours * 3600 * 1000; lost++; }
        sum += delta;
        Arena.pushLog(a, { t: ev.at, kind: 'defense', rival: inv.name, won: res.won, delta, gold: goldDelta, moon: phase.name });
        Arena.markResolved(a, ev);
        changed = true;
      }
      if (won + lost > 0) {
        UI.showToast(`Invasão ao covil: ${won} repelida(s), ${lost} perdida(s) • Glória ${sum >= 0 ? '+' : ''}${sum}.`);
        FX.play(lost > 0 ? 'lose' : 'win');
        checkAchievements();
      }
    }
  }
  if (changed) {
    StateManager.save();
    if (UI.activeTab === 'tab-hunt' && UI.subtab.hunt === 'arena') UI.renderTab('tab-hunt');
  }
}

function notifyTimers(now) {
  const s = StateManager.state;
  if (s.activity.type === 'working') {
    const w = Formulas.calculateWorkAccrued(s, now);
    if (w.isFinished && !Game.notified.work) {
      Game.notified.work = true;
      UI.showToast('Seu turno de vigília terminou — colete o fruto do trabalho.');
      FX.play('coin');
    }
  } else {
    Game.notified.work = false;
  }

  if (s.expedition) {
    const key = s.expedition.startTime;
    const done = (now - s.expedition.startTime) / 1000 >= s.expedition.durationSec;
    if (done && Game.notified.expKey !== key) {
      Game.notified.expKey = key;
      UI.showToast('O esquadrão retornou das trevas! Colete as recompensas.');
      FX.play('coin');
      FX.vibrate(80);
    }
  }
}

function safeTick() {
  try {
    tickLoop();
    UI.tick();
    Game.tickErrors = 0;
  } catch (e) {
    console.error('Erro no tick:', e);
    Game.tickErrors++;
    if (Game.tickErrors === 5) UI.showToast('Algo deu errado no jogo. Se persistir, exporte o save e recarregue.');
  }
}

// ============================================================================
// PRESTÍGIO
// ============================================================================
function performPrestigeReset(essenceGain, challengeId) {
  const old = StateManager.state;
  const hall = old.level >= 5 || essenceGain > 0
    ? Hall.push(old.hall, Hall.buildEntry(old, essenceGain))
    : old.hall;
  const fresh = StateManager.createDefaultState(old.name, old.faction);
  fresh.hall = hall;
  fresh.nemesis = null; // o Despertar apaga o rancor
  fresh.arena = old.arena; // o servidor e a Glória sobrevivem ao Despertar
  fresh.prestige = {
    ...old.prestige,
    count: old.prestige.count + (essenceGain > 0 ? 1 : 0),
    essence: old.prestige.essence + essenceGain
  };
  fresh.gold = 120 + (fresh.prestige.count * GameConfig.prestige.startingGoldPerAwakening);
  fresh.challenges = { active: challengeId, completed: { ...old.challenges.completed } };
  fresh.bestiary = { ...old.bestiary };
  fresh.lifetime = { ...old.lifetime };
  fresh.followers = old.followers.map(f => ({ ...f, onExpedition: false }));
  // Itens raros demais para se perder num reinício: runas soltas e Fragmentos Lunares persistem.
  fresh.runes = old.runes;
  fresh.materials.lunarShards = old.materials.lunarShards;
  fresh.flags = { ...old.flags };
  fresh.cloudOwnerId = old.cloudOwnerId;
  fresh.cloudSyncedAt = old.cloudSyncedAt;

  StateManager.state = fresh;
  UI.selectedSquad.clear();
  Game.huntTargets = Generators.generateHuntTargets(1);
  Game.currentBoss = Generators.generateMilestoneBoss(0);
  Game.notified = { work: false, expKey: null };
  clampResources();
  StateManager.save();
  refreshUI();
}

// ============================================================================
// NUVEM (SUPABASE)
// ============================================================================
async function adoptRemote(remoteRow, userId, auto = false) {
  StateManager.applyRemote(remoteRow, userId);
  callbacks.onAfterImport();
  UI.showToast(auto
    ? `Herói ${StateManager.state.name} carregado da nuvem!`
    : 'Save da nuvem carregado!');
}

/** Compara local × nuvem e age sem nunca sobrescrever em silêncio. */
async function reconcileWithCloud() {
  const user = CloudSync.user;
  if (!user || Game.reconciling) return;
  Game.reconciling = true;
  try {
    const row = await CloudSync.pullSave();
    const remote = row?.save_data || null;
    const decision = decideSync({
      local: StateManager.state, remote, userId: user.id, deviceId: StateManager.getDeviceId()
    });

    if (decision.action === 'load-remote') {
      await adoptRemote(row, user.id, true);
    } else if (decision.action === 'push-local') {
      StateManager.cloudPaused = false;
      const s = StateManager.state;
      if (!remote || s.updatedAt > (s.cloudSyncedAt || 0)) {
        await StateManager.forcePush();
      } else {
        StateManager.markSynced(s.cloudSyncedAt, user.id, row?.updated_at);
      }
    } else if (decision.action === 'ask') {
      const choice = await UI.syncChoiceDialog(decision, SYNC_REASON_TEXT[decision.reason]);
      if (choice === 'cloud') {
        await adoptRemote(row, user.id);
      } else if (choice === 'local') {
        const ok = await UI.confirm({
          title: 'Substituir o save da nuvem?',
          html: '<p>O herói que está na nuvem será <strong>sobrescrito</strong> pelo deste aparelho. Isso não pode ser desfeito.</p>',
          okLabel: 'Sim, substituir', danger: true
        });
        if (ok) {
          await StateManager.forcePush();
          UI.showToast('Nuvem atualizada com o herói deste aparelho.');
        } else {
          StateManager.cloudPaused = true;
          UI.showToast('Sincronização pausada. Decida quando quiser na aba Perfil.');
        }
      } else {
        StateManager.cloudPaused = true;
        UI.showToast('Sincronização pausada. Decida quando quiser na aba Perfil.');
      }
    }
  } catch (e) {
    UI.showToast(`Nuvem: ${cloudErrorText(e)}`);
  } finally {
    Game.reconciling = false;
    UI.renderTabIfActive('tab-settings');
  }
}

async function checkCloudDrift() {
  if (!CloudSync.user || !CloudSync.isReady() || StateManager.cloudPaused || Game.reconciling) return;
  if (!StateManager.state?.created || Date.now() - Game.lastDriftCheck < 30000) return;
  Game.lastDriftCheck = Date.now();
  try {
    const meta = await CloudSync.pullMeta();
    if (detectDrift({ state: StateManager.state, userId: CloudSync.user.id, deviceId: StateManager.getDeviceId(), meta })) {
      await reconcileWithCloud();
    }
  } catch (e) { console.warn('Verificação de deriva falhou:', e?.message || e); }
}

async function initCloud() {
  if (!CloudSync.isAvailable()) return;
  UI.renderTabIfActive('tab-settings');
  const user = await CloudSync.init((u, event) => {
    // Nunca chamar o Supabase dentro deste callback: adia para fora da pilha dele.
    setTimeout(() => {
      if (event === 'SIGNED_OUT') StateManager.cloudPaused = false;
      UI.renderTabIfActive('tab-settings');
    }, 0);
  });
  UI.renderTabIfActive('tab-settings');
  if (user && StateManager.state?.created) {
    Game.lastDriftCheck = Date.now();
    await reconcileWithCloud();
  }
}

// ============================================================================
// SERVICE WORKER
// ============================================================================
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  const run = () => {
    navigator.serviceWorker.register('./sw.js').then(reg => {
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && navigator.serviceWorker.controller) {
            UI.showToast('Nova versão instalada — recarregue a página para atualizar.');
          }
        });
      });
    }).catch(e => console.warn('Service worker:', e));
  };
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
}

// ============================================================================
// CALLBACKS DA INTERFACE
// ============================================================================
function buildCallbacks() {
  return {
    // ---------------- criação de personagem
    onCreateChar(faction, name) {
      const st = StateManager.createDefaultState(name, faction);
      StateManager.state = st;
      const profile = Formulas.getCombatProfile(Formulas.getEffectiveStats(st), 1, st);
      st.currentHp = profile.maxHp;
      StateManager.cloudPaused = false;
      StateManager.save();
      bootGame();
      // Se já houver sessão na nuvem, avalia vínculo (pergunta antes de sobrescrever qualquer coisa).
      if (CloudSync.user) reconcileWithCloud();
    },

    // ---------------- herói
    onUpgradeStat(statKey) {
      const s = StateManager.state;
      if (s.activity.type !== 'idle') return;
      const cost = Formulas.statUpgradeCost(s.stats[statKey], s);
      if (s.gold < cost) return;
      s.gold -= cost;
      s.stats[statKey] += 1;
      clampResources();
      FX.play('click');
      StateManager.save();
      refreshUI();
    },

    // ---------------- trabalho
    onStartWork(hours) {
      const s = StateManager.state;
      if (s.activity.type !== 'idle') return;
      s.activity = { type: 'working', startTime: Date.now(), durationSec: hours > 0 ? hours * 3600 : 0 };
      Game.notified.work = false;
      StateManager.save();
      refreshUI();
    },

    onClaimWork() {
      const s = StateManager.state;
      if (s.activity.type !== 'working') return;
      const accrued = Formulas.calculateWorkAccrued(s, Date.now());
      addGold(accrued.gold);
      const lv = grantXp(accrued.xp);
      s.activity = { type: 'idle', startTime: 0, durationSec: 0 };
      FX.play('coin');
      if (lv.gained > 0) FX.play('levelup');
      checkAchievements();
      StateManager.save();
      refreshUI();
      UI.showToast(`Coletado: +${SafeMath.formatNumber(accrued.gold)} Ouro e +${SafeMath.formatNumber(accrued.xp)} XP!`);
    },

    onUpgradeHideout(buildingId) {
      const s = StateManager.state;
      const cfg = GameConfig.hideoutBuildings[buildingId];
      if (!cfg) return;
      const lvl = s.hideout[buildingId] || 0;
      if (lvl >= cfg.maxLevel) return;
      const cost = Formulas.hideoutUpgradeCost(buildingId, lvl, s);
      if (s.gold < cost) return;
      s.gold -= cost;
      s.hideout[buildingId] = lvl + 1;
      clampResources();
      FX.play('click');
      StateManager.save();
      refreshUI();
    },

    // ---------------- clã & expedições
    onRecruitFollower() {
      const s = StateManager.state;
      const maxSlots = WorldSystems.getMaxClanSlots(s);
      const cost = WorldSystems.getRecruitCost(s.followers.length);
      if (s.followers.length >= maxSlots || s.gold < cost || s.expedition) return;
      s.gold -= cost;
      const follower = WorldSystems.generateFollower(s.level, s.followers);
      s.followers.push(follower);
      FX.play('drop');
      StateManager.save();
      refreshUI();
      UI.showToast(`${follower.name} (${follower.className}) juntou-se ao clã!`);
    },

    onStartExpedition(regionId, squadUids, hours) {
      const s = StateManager.state;
      if (s.expedition) return;
      const now = Date.now();
      const squad = s.followers.filter(f =>
        squadUids.includes(f.uid) && !f.onExpedition && !WorldSystems.isFollowerInjured(f, now));
      if (squad.length === 0) { UI.showToast('Escale ao menos um seguidor saudável.'); return; }
      if (!GameConfig.expeditionRegions.some(r => r.id === regionId)) return;

      const d = WorldSystems.getExpeditionDurations(hours, squad);
      squad.forEach(f => { f.onExpedition = true; });
      s.expedition = {
        regionId,
        squadUids: squad.map(f => f.uid),
        startTime: now,
        durationSec: d.durationSec,
        baseDurationSec: d.nominalSec
      };
      UI.selectedSquad.clear();
      StateManager.save();
      refreshUI();
      UI.showToast('Esquadrão enviado em expedição!');
    },

    onClaimExpedition() {
      const s = StateManager.state;
      if (!s.expedition) return;
      const now = Date.now();
      const elapsed = Math.floor((now - s.expedition.startTime) / 1000);
      if (elapsed < s.expedition.durationSec) { UI.showToast('A expedição ainda está em andamento.'); return; }

      const squad = s.followers.filter(f => s.expedition.squadUids.includes(f.uid));
      const rewards = WorldSystems.resolveExpeditionRewards(s.expedition, squad, s);
      squad.forEach(f => { f.onExpedition = false; });

      s.materials.scrap += rewards.scrap;
      s.materials.lunarShards += rewards.lunarShards;
      const lv = grantXp(rewards.xp);
      if (rewards.foundRune) s.runes.push(rewards.foundRune);
      s.lifetime.expeditionsCompleted += 1;

      let injuryText = '';
      if (rewards.injured) {
        const victim = s.followers.find(f => f.uid === rewards.injured.uid);
        if (victim) victim.injuredUntil = now + rewards.injured.sec * 1000;
        injuryText = ` ${rewards.injured.name} voltou ferido(a) e se recupera por ${Math.ceil(rewards.injured.sec / 60)} min.`;
      }
      s.expedition = null;
      Game.notified.expKey = null;

      FX.play(rewards.foundRune ? 'drop' : 'coin');
      if (lv.gained > 0) FX.play('levelup');
      checkAchievements();
      StateManager.save();
      refreshUI();
      UI.showToast(`${rewards.regionName}: +${rewards.scrap} Sucata, +${rewards.lunarShards} Frag. Lunares${rewards.foundRune ? `, ${rewards.foundRune.name}` : ''}!${injuryText}`);
    },

    // ---------------- combate
    onHuntTarget(target) {
      const s = StateManager.state;
      const cost = GameConfig.curves.huntEnergyCost;
      if (s.currentEnergy < cost || s.activity.type !== 'idle') return;
      startBattle(target, {}, () => { s.currentEnergy -= cost; });
    },

    onRefreshTargets() {
      const old = Game.huntTargets.map(t => t.name);
      Game.huntTargets = Generators.generateHuntTargets(StateManager.state.level, Math.random, old);
      FX.play('click');
      refreshUI();
      UI.triggerPulse('hunt-targets-list');
      UI.showToast('Novos alvos avistados nas sombras.');
    },

    onAutoHunt() {
      const s = StateManager.state;
      const cost = GameConfig.curves.huntEnergyCost;
      if (s.currentEnergy < cost || s.activity.type !== 'idle') return;
      if (UI.isCombatBusy()) { UI.showToast('Combate em andamento.'); return; }
      const maxHp = () => Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s).maxHp;

      let runs = 0, wins = 0, levelUps = 0;
      const frames = [];
      while (s.currentEnergy >= cost && runs < GameConfig.curves.autoHuntMaxRuns && s.currentHp > maxHp() * 0.3) {
        s.currentEnergy -= cost;
        const target = Game.huntTargets[0] || Generators.generateHuntTargets(s.level)[0];
        const res = executeSingleBattle(target);
        if (runs > 0) frames.push({ html: `<span class="log-lore">— caçada ${runs + 1} —</span>`, kind: 'lore' });
        frames.push(...res.frames);
        levelUps += res.levelUps;
        runs++;
        if (res.won) wins++; else break;
      }
      UI.showCombatFrames(frames);
      FX.play(wins > 0 ? 'win' : 'lose');
      if (levelUps > 0) { UI.showToast(`Nível ${s.level}! HP e Energia restaurados.`); FX.play('levelup'); }
      checkAchievements();
      StateManager.save();
      refreshUI();
    },

    onFightBoss() {
      const s = StateManager.state;
      const cost = GameConfig.curves.bossEnergyCost;
      const nowSec = Math.floor(Date.now() / 1000);
      if (s.currentEnergy < cost || s.activity.type !== 'idle') return;
      if (nowSec < s.lastBossAttempt + GameConfig.curves.bossCooldownSec) return;
      startBattle(Game.currentBoss, { milestoneBoss: true }, () => {
        s.currentEnergy -= cost;
        s.lastBossAttempt = nowSec;
      });
    },

    onFightNemesis() {
      const s = StateManager.state;
      const cost = Nemesis.energyCost();
      if (!s.nemesis || s.currentEnergy < cost || s.activity.type !== 'idle') return;
      startBattle(Nemesis.generateEnemy(s.nemesis, s.level), {}, () => { s.currentEnergy -= cost; });
    },

    onArenaAttack(rivalId) {
      const s = StateManager.state;
      if (s.level < Arena.minLevel) { UI.showToast(`A Arena abre no nível ${Arena.minLevel}.`); return; }
      if (s.activity.type !== 'idle') return;
      const now = Date.now();
      const phase = WorldSystems.getCurrentMoonPhase(now);
      if (Arena.attacksLeft(s.arena, s.faction, phase.id, now) <= 0) { UI.showToast('Sem ataques restantes hoje. A cota renova à meia-noite.'); return; }
      const maxHp = Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s).maxHp;
      if (s.currentHp < maxHp * Arena.minHpPct) { UI.showToast(`Você está ferido demais para a Arena (mín. ${Math.round(Arena.minHpPct * 100)}% da vida).`); return; }
      const rival = Arena.currentRivals(s, now).find(r => r.id === rivalId);
      if (!rival) return;
      startBattle(Arena.toEnemy(rival, s.faction), {}, () => {
        Arena.rolloverDay(s.arena, now);
        s.arena.attacksUsed += 1;
        s.arena.seasonAttacks += 1;
      });
    },

    onFightAbyss() {
      const s = StateManager.state;
      if (s.activity.type !== 'idle') return;
      startBattle(AbyssEngine.generateFloorEnemy(s.abyss.floor), { abyss: true });
    },

    onAbyssNav(delta) {
      WorldSystems.stepAbyssFloor(StateManager.state.abyss, delta);
      StateManager.save(false);
      refreshUI();
    },

    onClaimQuest(idx) {
      const s = StateManager.state;
      const q = s.quests[idx];
      if (!q || q.progress < q.target) return;
      addGold(q.rewardGold);
      const lv = grantXp(q.rewardXp);
      const fresh = Generators.generateQuests(s.level).find(f => f.type === q.type);
      if (fresh) s.quests[idx] = fresh;
      FX.play('coin');
      if (lv.gained > 0) FX.play('levelup');
      checkAchievements();
      StateManager.save();
      refreshUI();
      UI.showToast('Recompensa de missão coletada!');
    },

    // ---------------- loja & bolsa
    onBuyItem(idx) {
      const s = StateManager.state;
      const item = s.shopStock[idx];
      if (!item || s.gold < item.price) return;
      if (WorldSystems.isBagFull(s)) { UI.showToast('Bolsa cheia! Venda ou sucate algo antes.'); return; }
      if (item.effect === 'restore_energy' && s.inventory.filter(i => i.effect === 'restore_energy').length >= GameConfig.curves.energyPotionBagCap) {
        UI.showToast(`Você já carrega ${GameConfig.curves.energyPotionBagCap} tônicos. Use ou venda um antes.`);
        return;
      }
      s.gold -= item.price;
      s.inventory.push({ ...item, uid: `inv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` });
      if (item.type !== 'consumable') s.shopStock.splice(idx, 1);
      FX.play('coin');
      StateManager.save();
      refreshUI();
      UI.showToast(`${item.name} adicionado à Bolsa!`);
    },

    onSellItem(uid) {
      const s = StateManager.state;
      const idx = findInvIdx(uid);
      if (idx < 0) return;
      const item = s.inventory[idx];
      const sellPrice = WorldSystems.getItemSellValue(item);
      const runes = releaseRunes(item);
      addGold(sellPrice);
      s.inventory.splice(idx, 1);
      FX.play('coin');
      checkAchievements();
      StateManager.save();
      refreshUI();
      UI.showToast(`${item.name} vendido por +${SafeMath.formatNumber(sellPrice)} Ouro!${runes ? ` (${runes} runa(s) devolvida(s))` : ''}`);
    },

    onRefreshShop() {
      const s = StateManager.state;
      if (s.gold < 25) return;
      s.gold -= 25;
      s.shopStock = Generators.generateShopStock(s.level);
      StateManager.save();
      refreshUI();
    },

    onUseConsumable(uid) {
      const s = StateManager.state;
      const idx = findInvIdx(uid);
      if (idx < 0) return;
      const item = s.inventory[idx];
      if (item.type !== 'consumable') return;
      if (item.effect === 'heal_hp' && s.challenges?.active === 'blood_thirst') {
        UI.showToast('A Maldição da Sede proíbe qualquer cura!');
        return;
      }
      const combat = Formulas.getCombatProfile(Formulas.getEffectiveStats(s), s.level, s);
      if (item.effect === 'heal_hp') {
        s.currentHp = Math.min(combat.maxHp, s.currentHp + Math.ceil(combat.maxHp * item.amountPct));
        FX.play('heal');
      } else if (item.effect === 'restore_energy') {
        const r = WorldSystems.useEnergyPotion(s, item, Formulas.getMaxEnergy(s));
        if (!r.ok) {
          UI.showToast(r.reason === 'full'
            ? 'Sua energia já está cheia.'
            : `Você está saturado de tônicos. Volte em ${Math.ceil(r.resetsInSec / 60)} min.`);
          return;
        }
        FX.play('heal');
        UI.showToast(`${item.name}: +${r.gained} Energia (${Math.round(r.mult * 100)}% do efeito).`);
        s.inventory.splice(idx, 1);
        StateManager.save();
        refreshUI();
        return;
      }
      s.inventory.splice(idx, 1);
      StateManager.save();
      refreshUI();
      UI.showToast(`${item.name} utilizado!`);
    },

    onEquipItem(uid) {
      const s = StateManager.state;
      const idx = findInvIdx(uid);
      if (idx < 0) return;
      const item = s.inventory[idx];
      if (item.type === 'consumable') return;
      if (s.challenges?.active === 'bare_hands' && (item.slot === 'weapon' || item.slot === 'relic')) {
        UI.showToast('Bloqueado pelo desafio Mãos Nuas!');
        return;
      }
      const previous = s.equipment[item.slot];
      s.equipment[item.slot] = item;
      s.inventory.splice(idx, 1);
      if (previous) s.inventory.push(previous);
      clampResources();
      FX.play('click');
      StateManager.save();
      refreshUI();
      UI.triggerPulse('equipped-slots');
      UI.showToast(`${item.name} equipado!`);
    },

    onUnequipItem(slot) {
      const s = StateManager.state;
      const item = s.equipment[slot];
      if (!item) return;
      if (WorldSystems.isBagFull(s)) { UI.showToast('Bolsa cheia! Libere espaço antes de remover o item.'); return; }
      s.equipment[slot] = null;
      s.inventory.push(item);
      clampResources();
      StateManager.save();
      refreshUI();
      UI.triggerPulse('equipped-slots');
      UI.showToast(`${item.name} removido e guardado na Bolsa.`);
    },

    onSalvageItem(uid) {
      const s = StateManager.state;
      const idx = findInvIdx(uid);
      if (idx < 0) return;
      const item = s.inventory[idx];
      if (item.type === 'consumable') return;
      const scrap = WorldSystems.getSalvageValue(item);
      const runes = releaseRunes(item);
      s.materials.scrap += scrap;
      s.inventory.splice(idx, 1);
      FX.play('click');
      StateManager.save();
      refreshUI();
      UI.showToast(`Item sucatado: +${scrap} Sucata Arcana!${runes ? ` (${runes} runa(s) devolvida(s))` : ''}`);
    },

    /** Sucata em massa; preserva o que seria melhora sobre o equipado. */
    onSalvageBulk(maxRarity) {
      const s = StateManager.state;
      const allowed = maxRarity === 'uncommon' ? ['common', 'uncommon'] : ['common'];
      let count = 0, scrap = 0, kept = 0;
      s.inventory = s.inventory.filter(item => {
        if (item.type !== 'equipment' || !allowed.includes(item.rarity)) return true;
        const cmp = WorldSystems.compareItemWithEquipped(item, s.equipment[item.slot]);
        if (cmp.totalScoreDelta > 0) { kept++; return true; }
        scrap += WorldSystems.getSalvageValue(item);
        releaseRunes(item);
        count++;
        return false;
      });
      s.materials.scrap += scrap;
      if (count > 0) FX.play('click');
      StateManager.save();
      refreshUI();
      UI.showToast(count > 0
        ? `${count} item(ns) sucatado(s): +${scrap} Sucata.${kept ? ` ${kept} melhor(es) que o equipado foram preservados.` : ''}`
        : (kept ? `Nenhum sucatado: ${kept} item(ns) seriam melhoria.` : 'Nada para sucatar.'));
    },

    // ---------------- forja & runas
    onForgeUpgrade(slot) {
      const s = StateManager.state;
      const item = s.equipment[slot];
      if (!item || item.upgradeLevel >= GameConfig.curves.maxUpgradeLevel) return;
      const cost = WorldSystems.getForgeUpgradeCost(item, s);
      if (s.materials.scrap < cost.scrap || s.gold < cost.gold) return;
      s.materials.scrap -= cost.scrap;
      s.gold -= cost.gold;
      item.upgradeLevel = (item.upgradeLevel || 0) + 1;
      clampResources();
      FX.play('hit');
      StateManager.save();
      refreshUI();
      UI.showToast(`${item.name} aprimorado para +${item.upgradeLevel}!`);
    },

    onTemperItem(slot) {
      const s = StateManager.state;
      const item = s.equipment[slot];
      if (!item) return;
      const cost = WorldSystems.getTemperCost(item);
      if (cost === null || s.materials.lunarShards < cost) return;
      s.materials.lunarShards -= cost;
      item.temper = (item.temper || 0) + 1;
      clampResources();
      FX.play('skill');
      StateManager.save();
      refreshUI();
      UI.showToast(`${item.name} temperado pela lua (Têmpera ${item.temper}/${GameConfig.curves.temperCosts.length})!`);
    },

    onSocketRune(slot, runeUid) {
      const s = StateManager.state;
      const item = s.equipment[slot];
      const rIdx = s.runes.findIndex(r => r.uid === runeUid);
      if (!item || rIdx < 0) return;
      const maxSlots = WorldSystems.getItemRuneSlots(item, s);
      item.runes = item.runes || [];
      if (item.runes.length >= maxSlots) { UI.showToast('Este item não tem mais soquetes livres.'); return; }
      const [rune] = s.runes.splice(rIdx, 1);
      item.runes.push(rune.id);
      clampResources();
      FX.play('skill');
      StateManager.save();
      refreshUI();
      UI.showToast(`${rune.name} encaixada em ${item.name}!`);
    },

    onUnsocketRune(slot, runeIdx) {
      const s = StateManager.state;
      const item = s.equipment[slot];
      if (!item?.runes?.[runeIdx]) return;
      const [removedId] = item.runes.splice(runeIdx, 1);
      const rune = WorldSystems.createRune(removedId);
      if (rune) s.runes.push(rune);
      clampResources();
      StateManager.save();
      refreshUI();
    },

    // ---------------- prestígio & desafios
    onBuyPrestigeUpgrade(upgId) {
      const s = StateManager.state;
      const cfg = GameConfig.prestige.upgrades[upgId];
      if (!cfg) return;
      const lvl = s.prestige.upgrades[upgId] || 0;
      if (lvl >= cfg.maxLevel) return;
      const cost = Formulas.prestigeUpgradeCost(upgId, lvl);
      if (s.prestige.essence < cost) return;
      s.prestige.essence -= cost;
      s.prestige.upgrades[upgId] = lvl + 1;
      clampResources();
      FX.play('skill');
      StateManager.save();
      refreshUI();
      UI.showToast(`${cfg.name} aprimorado para o Nível ${lvl + 1}!`);
    },

    async onAwaken() {
      const s = StateManager.state;
      if (s.level < GameConfig.prestige.minLevelRequired) return;
      const gain = Formulas.calculatePrestigeGain(s);
      const warnChallenge = s.challenges?.active
        ? '<p class="dialog-warn">Despertar agora <strong>abandona o Desafio de Sangue</strong> em andamento.</p>' : '';
      const warnExp = s.expedition ? '<p class="dialog-warn">A expedição em andamento será perdida.</p>' : '';
      const ok = await UI.confirm({
        title: 'Despertar Ancestral',
        html: `<p>Você receberá <strong>+${SafeMath.formatNumber(gain)} Essências</strong>.</p>
               <p>Reinicia: nível, ouro, atributos, equipamentos, bolsa, esconderijo e Abismo.</p>
               <p>Permanece: essências e dons, bestiário, conquistas, clã, runas soltas e Fragmentos Lunares.</p>${warnChallenge}${warnExp}`,
        okLabel: 'Despertar', danger: true
      });
      if (!ok) return;
      performPrestigeReset(gain, null);
      FX.play('levelup');
      UI.showToast(`Despertar concluído! +${SafeMath.formatNumber(gain)} Essências!`);
    },

    async onStartChallenge(challengeId) {
      const s = StateManager.state;
      const ch = GameConfig.prestige.challenges[challengeId];
      if (!ch) return;
      const gain = s.level >= GameConfig.prestige.minLevelRequired ? Formulas.calculatePrestigeGain(s) : 0;
      const replacing = s.challenges?.active ? '<p class="dialog-warn">O desafio atual será <strong>abandonado</strong>.</p>' : '';
      const ok = await UI.confirm({
        title: `Iniciar: ${ch.name}`,
        html: `<p><strong>Restrição:</strong> ${escapeHtml(ch.restrictionDesc)}</p>
               <p><strong>Meta:</strong> ${escapeHtml(ch.goalDesc)}</p>
               <p><strong>Recompensa:</strong> ${escapeHtml(ch.rewardDesc)}</p>
               <p>${gain > 0 ? `Você receberá <strong>+${SafeMath.formatNumber(gain)} Essências</strong> e o ciclo reinicia.` : 'O ciclo reinicia <strong>sem Essências</strong> (nível abaixo do mínimo).'}</p>${replacing}`,
        okLabel: 'Aceitar o desafio', danger: true
      });
      if (!ok) return;
      performPrestigeReset(gain, challengeId);
      UI.showToast('Novo ciclo iniciado sob Desafio de Sangue!');
    },

    onCompleteChallenge() {
      const s = StateManager.state;
      const chId = s.challenges?.active;
      const ch = GameConfig.prestige.challenges[chId];
      if (!ch) return;
      // Revalida a meta (a UI sozinha não basta).
      if (s.level < ch.targetLevel || Formulas.getClearedFloors(s) < ch.targetAbyss) {
        UI.showToast('A meta do desafio ainda não foi cumprida.');
        return;
      }
      s.challenges.completed[chId] = true;
      s.challenges.active = null;
      FX.play('levelup');
      StateManager.save();
      refreshUI();
      UI.showToast('Desafio de Sangue concluído! Bônus permanente desbloqueado.');
    },

    // ---------------- nuvem (Supabase)
    async onCloudLogin(email, password) {
      if (!email || !password) { UI.showToast('Informe e-mail e senha.'); return; }
      try {
        await CloudSync.signIn(email, password);
        UI.showToast('Conectado à nuvem!');
        UI.renderTabIfActive('tab-settings');
        await reconcileWithCloud();
      } catch (e) {
        UI.showToast(`Erro no login: ${cloudErrorText(e)}`);
      }
    },

    /** Login a partir da tela de criação de personagem (aparelho novo). */
    async onOnboardLogin(email, password) {
      if (!email || !password) { UI.setOnboardMsg('Informe e-mail e senha.'); return; }
      UI.setOnboardMsg('Conectando…');
      try {
        await CloudSync.signIn(email, password);
        const row = await CloudSync.pullSave();
        if (!row?.save_data) {
          UI.setOnboardMsg('Conectado, mas não há herói salvo nesta conta. Crie um novo abaixo — ele será salvo na nuvem.');
          return;
        }
        UI.setOnboardMsg('');
        await adoptRemote(row, CloudSync.user.id, true);
      } catch (e) {
        UI.setOnboardMsg(`Erro: ${cloudErrorText(e)}`);
      }
    },

    async onCloudRegister(email, password) {
      if (!email || !password) { UI.showToast('Informe e-mail e senha.'); return; }
      try {
        await CloudSync.signUp(email, password);
        UI.showToast('Conta criada! Verifique seu e-mail se a confirmação estiver ativa.');
        UI.renderTabIfActive('tab-settings');
      } catch (e) {
        UI.showToast(`Erro ao cadastrar: ${cloudErrorText(e)}`);
      }
    },

    async onCloudPush() {
      try {
        if (!StateManager.state.created) { UI.showToast('Crie um herói antes de enviar.'); return; }
        const meta = await CloudSync.pullMeta();
        if (detectDrift({ state: StateManager.state, userId: CloudSync.user.id, deviceId: StateManager.getDeviceId(), meta })) {
          await reconcileWithCloud();
          return;
        }
        await StateManager.forcePush();
        UI.renderTabIfActive('tab-settings');
        UI.showToast('Progresso salvo na nuvem!');
      } catch (e) {
        UI.showToast(`Erro ao enviar: ${cloudErrorText(e)}`);
      }
    },

    async onCloudPull() {
      try {
        const row = await CloudSync.pullSave();
        if (!row?.save_data) { UI.showToast('Nenhum save encontrado na nuvem.'); return; }
        const R = summarizeSave(row.save_data);
        const L = summarizeSave(StateManager.state);
        const ok = await UI.confirm({
          title: 'Baixar da nuvem?',
          html: `<p>O progresso <strong>deste aparelho</strong> (${escapeHtml(L.name)}, Nv ${L.level}) será substituído por <strong>${escapeHtml(R.name)}, Nv ${R.level}</strong> da nuvem.</p>`,
          okLabel: 'Substituir progresso local', danger: true
        });
        if (!ok) return;
        await adoptRemote(row, CloudSync.user.id);
      } catch (e) {
        UI.showToast(`Erro ao baixar: ${cloudErrorText(e)}`);
      }
    },

    async onCloudResume() {
      StateManager.cloudPaused = false;
      await reconcileWithCloud();
    },

    async onCloudLogout() {
      try {
        try { await StateManager.flushCloud({ force: true }); } catch { /* melhor esforço */ }
        await CloudSync.signOut();
        StateManager.cloudPaused = false;
        UI.renderTabIfActive('tab-settings');
        UI.showToast('Desconectado da nuvem. Seu progresso local continua aqui.');
      } catch (e) {
        UI.showToast(`Erro ao sair: ${cloudErrorText(e)}`);
      }
    },

    // ---------------- backup, testes, reset
    onAfterImport() {
      const s = StateManager.state;
      UI.selectedSquad.clear();
      Game.notified = { work: false, expKey: null };
      bootGame();
      UI.applyFactionTheme(s.faction);
    },

    onRunTests() {
      const out = document.getElementById('diagnostics-output');
      const results = Diagnostics.runAll();
      const okCount = results.filter(r => r.pass).length;
      out.innerHTML = results.map(r =>
        `<div style="color:${r.pass ? 'var(--success)' : 'var(--danger)'}">${r.pass ? '[OK]' : '[FALHA]'} ${escapeHtml(r.label)}</div>`
      ).join('') + `<div style="margin-top:6px; font-weight:700;">${okCount}/${results.length} testes passaram</div>`;
    },

    async onResetGame() {
      const loggedIn = Boolean(CloudSync.user);
      const choice = await UI.dialog({
        title: 'Apagar todo o progresso?',
        html: `<p>Isto apaga o herói deste aparelho <strong>permanentemente</strong>.</p>${loggedIn ? '<p>Você está conectado: escolha se o save da nuvem também deve ser apagado.</p>' : ''}`,
        buttons: [
          { label: 'Cancelar', value: 'cancel' },
          { label: 'Apagar só neste aparelho', value: 'local', variant: 'danger' },
          ...(loggedIn ? [{ label: 'Apagar aparelho e nuvem', value: 'both', variant: 'danger' }] : [])
        ],
        dismissValue: 'cancel'
      });
      if (choice === 'cancel') return;
      if (choice === 'both') {
        try {
          await CloudSync.deleteSave();
        } catch (e) {
          UI.showToast(`Não foi possível apagar a nuvem: ${cloudErrorText(e)}`);
          return;
        }
      }
      StateManager.resetAll();
      location.reload();
    }
  };
}

// ============================================================================
// BOOT
// ============================================================================
function seedAchievementTiers() {
  const s = StateManager.state;
  if (!s.flags.achTiers) s.flags.achTiers = Formulas.getAchievementTiers(s.lifetime);
}

/** Idempotente: pode ser chamado de novo após importar/baixar da nuvem. */
function bootGame() {
  const s = StateManager.state;
  UI.hideFactionScreen();
  UI.applyFactionTheme(s.faction);
  Game.huntTargets = Generators.generateHuntTargets(s.level);
  Game.currentBoss = Generators.generateMilestoneBoss(s.bossesDefeated);
  seedAchievementTiers();
  clampResources();
  processOfflineProgress();
  processArena(Date.now());

  if (!Game.booted) {
    Game.booted = true;
    Game.tickTimer = setInterval(safeTick, 1000);
  }
  refreshUI();
}

function init() {
  FX.load();
  const hasSave = StateManager.load();
  callbacks = buildCallbacks();
  UI.bind(callbacks, Game);
  StateManager.onCloudConflict = () => { reconcileWithCloud(); };
  registerServiceWorker();

  if (hasSave && StateManager.state.created) bootGame();
  else UI.showFactionScreen();

  // A nuvem nunca bloqueia o jogo: inicia em segundo plano.
  initCloud();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (StateManager.state?.created) StateManager.save(false);
      StateManager.flushCloud({ force: true });
    } else {
      checkCloudDrift();
    }
  });
  window.addEventListener('pagehide', () => {
    if (StateManager.state?.created) StateManager.save(false);
  });
}

init();
