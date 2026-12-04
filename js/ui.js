/**
 * ============================================================================
 * UI.JS — INTERFACE (V5)
 * ============================================================================
 *  - Só a aba ativa é redesenhada (renderAll → header + aba atual).
 *  - tick() roda a cada segundo e só mexe em textos/barras/estado de botões.
 *  - Botões sensíveis a recursos usam data-need-* e são reavaliados no tick.
 *  - Todo texto vindo de save/nuvem passa por escapeHtml.
 */
import { GameConfig } from './config.js';
import { Formulas } from './formulas.js';
import { WorldSystems } from './systems.js';
import { AbyssEngine, ABYSS_SPECIES, BESTIARY_MILESTONES } from './abyss.js';
import { StateManager } from './state.js';
import { SafeMath, escapeHtml } from './utils.js';
import { iconHTML, hydrateStaticIcons } from './icons.js';
import { CloudSync } from './supabase.js';
import { Narrative } from './narrative.js';
import { FX } from './fx.js';
import { Nemesis } from './nemesis.js';
import { Hall } from './hall.js';
import { Arena } from './arena.js';

const STAT_META = [
  { key: 'strength', label: 'Força', iconKey: 'stats.strength', tone: 'crimson', desc: 'Dano físico e sangramento.' },
  { key: 'defense', label: 'Defesa', iconKey: 'stats.defense', tone: 'moon', desc: 'Reduz dano recebido.' },
  { key: 'agility', label: 'Agilidade', iconKey: 'stats.agility', tone: 'energy', desc: 'Esquiva e chance crítica.' },
  { key: 'vitality', label: 'Vitalidade', iconKey: 'stats.vitality', tone: 'hp', desc: 'Aumenta o HP máximo.' }
];
const SLOT_NAMES = { weapon: 'Arma', armor: 'Armadura', relic: 'Relíquia' };
const STAT_SHORT = { strength: 'FOR', defense: 'DEF', agility: 'AGI', vitality: 'VIT' };
const SUBTABS = {
  hunt: ['hunt', 'abyss', 'bestiary', 'quests', 'arena'],
  work: ['work', 'clan'],
  prestige: ['awaken', 'challenges', 'hall'],
  settings: ['stats', 'backup']
};
const PREFIX = { hunt: 'h', work: 'd', prestige: 'p', settings: 's' };
const TAB_IDS = ['tab-character', 'tab-hunt', 'tab-work', 'tab-prestige', 'tab-market', 'tab-settings'];

const $ = (id) => document.getElementById(id);
const fmt = (n) => SafeMath.formatNumber(n);
const pad = (v) => String(v).padStart(2, '0');
const hms = (s) => `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(Math.floor(s % 60))}`;
const itemIcon = (item) => item.iconKey || (item.type === 'consumable' ? 'items.potionSmall' : `items.${item.slot}`);
const gold = (size = 'xs') => iconHTML('currency.gold', { size, tone: 'gold' });

export const UI = {
  selectedWorkHours: 1,
  selectedExpHours: 2,
  selectedExpRegion: 'catacombs',
  selectedSquad: new Set(),
  subtab: { hunt: 'hunt', work: 'work', market: 'shop', prestige: 'awaken', settings: 'stats' },
  activeTab: 'tab-character',

  cb: null,
  game: null,
  _headerFrozen: false,
  _combat: null,       // { timer, frames, i, onDone, res }
  _toastQueue: [],
  _toastBusy: false,
  _dialogResolve: null,
  _bound: false,

  // ==========================================================================
  // BIND
  // ==========================================================================
  bind(callbacks, game) {
    this.cb = callbacks;
    this.game = game;
    if (this._bound) return;
    this._bound = true;
    hydrateStaticIcons(document);

    // gesto do usuário libera o áudio
    document.addEventListener('pointerdown', () => FX.unlock(), { passive: true });

    // navegação inferior
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.tab;
        TAB_IDS.forEach(id => $(id).classList.toggle('active', id === this.activeTab));
        document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b === btn));
        FX.play('click');
        this.renderTab(this.activeTab);
        window.scrollTo?.(0, 0);
      });
    });

    // sub-abas
    Object.entries(SUBTABS).forEach(([tab, subs]) => {
      subs.forEach(sub => {
        $(`subtab-${PREFIX[tab]}-${sub}`)?.addEventListener('click', () => {
          this.subtab[tab] = sub;
          this.renderTab(`tab-${tab === 'hunt' ? 'hunt' : tab}`);
        });
      });
    });
    ['shop', 'inventory', 'forge'].forEach(sub => {
      $(`subtab-m-${sub}`).addEventListener('click', () => { this.subtab.market = sub; this.renderTab('tab-market'); });
    });

    // criação de personagem + prólogo
    const startFaction = (faction) => {
      const raw = $('player-name-input').value;
      const name = raw.trim().replace(/[<>]/g, '').slice(0, 18) || (faction === 'vampire' ? 'Vladislav' : 'Fenrir');
      FX.unlock();
      this.showPrologue(faction, name);
    };
    $('btn-choose-vampire').addEventListener('click', () => startFaction('vampire'));
    $('btn-choose-werewolf').addEventListener('click', () => startFaction('werewolf'));
    $('btn-onboard-login')?.addEventListener('click', () => {
      this.cb.onOnboardLogin?.($('onboard-email').value.trim(), $('onboard-password').value);
    });

    // trabalho
    document.querySelectorAll('.work-option-btn[data-hours]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.selectedWorkHours = Number(btn.dataset.hours);
        document.querySelectorAll('#work-setup-panel .work-option-btn').forEach(b => b.classList.toggle('selected', b === btn));
      });
    });
    $('btn-start-work').addEventListener('click', () => this.cb.onStartWork(this.selectedWorkHours));
    $('btn-claim-work').addEventListener('click', () => this.cb.onClaimWork());

    // clã & expedições
    $('btn-recruit-follower').addEventListener('click', () => this.cb.onRecruitFollower());
    document.querySelectorAll('.exp-dur-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.selectedExpHours = Number(btn.dataset.hours);
        document.querySelectorAll('.exp-dur-btn').forEach(b => b.classList.toggle('selected', b === btn));
        this.updateSquadInfo();
      });
    });
    $('btn-start-expedition').addEventListener('click', () => {
      this.cb.onStartExpedition(this.selectedExpRegion, Array.from(this.selectedSquad), this.selectedExpHours);
    });
    $('btn-claim-expedition').addEventListener('click', () => this.cb.onClaimExpedition());

    // combate
    $('btn-refresh-targets').addEventListener('click', () => this.cb.onRefreshTargets());
    $('btn-auto-hunt').addEventListener('click', () => this.cb.onAutoHunt());
    $('btn-fight-boss').addEventListener('click', () => this.cb.onFightBoss());
    $('btn-fight-abyss').addEventListener('click', () => this.cb.onFightAbyss());
    $('btn-fight-nemesis').addEventListener('click', () => this.cb.onFightNemesis());
    $('btn-abyss-prev')?.addEventListener('click', () => this.cb.onAbyssNav(-1));
    $('btn-abyss-next')?.addEventListener('click', () => this.cb.onAbyssNav(1));
    $('btn-abyss-top')?.addEventListener('click', () => this.cb.onAbyssNav('top'));
    $('btn-skip-combat')?.addEventListener('click', () => this.skipCombat());

    $('btn-refresh-shop').addEventListener('click', () => this.cb.onRefreshShop());
    $('btn-awaken').addEventListener('click', () => this.cb.onAwaken());

    // nuvem
    const creds = () => [$('cloud-email').value.trim(), $('cloud-password').value];
    $('btn-cloud-login').addEventListener('click', () => this.cb.onCloudLogin(...creds()));
    $('btn-cloud-register').addEventListener('click', () => this.cb.onCloudRegister(...creds()));
    $('btn-cloud-push').addEventListener('click', () => this.cb.onCloudPush());
    $('btn-cloud-pull').addEventListener('click', () => this.cb.onCloudPull());
    $('btn-cloud-logout').addEventListener('click', () => this.cb.onCloudLogout());
    $('btn-cloud-resume')?.addEventListener('click', () => this.cb.onCloudResume());

    // backup
    $('btn-export-save').addEventListener('click', () => {
      const box = $('save-data-textarea');
      box.value = StateManager.exportBase64();
      box.select();
      this.showToast('Save exportado! Copie o código e guarde-o em lugar seguro.');
    });
    $('btn-import-save').addEventListener('click', async () => {
      const code = $('save-data-textarea').value;
      if (!code.trim()) { this.showToast('Cole o código do save na caixa primeiro.'); return; }
      const ok = await this.confirm({
        title: 'Importar save?',
        html: '<p>O progresso <strong>deste aparelho</strong> será substituído pelo do código colado.</p>',
        okLabel: 'Importar', danger: true
      });
      if (!ok) return;
      try {
        StateManager.importBase64(code);
        this.cb.onAfterImport();
        this.showToast('Save importado com sucesso!');
      } catch (e) {
        this.showToast(`Erro: ${e.message}`);
      }
    });
    $('btn-run-tests').addEventListener('click', () => this.cb.onRunTests());
    $('btn-reset-save').addEventListener('click', () => this.cb.onResetGame());
    $('btn-close-modal').addEventListener('click', () => $('offline-modal').classList.add('hidden'));

    // opções de efeitos (por aparelho)
    [['opt-sfx', 'sfx'], ['opt-vibrate', 'vibrate'], ['opt-animate', 'animateCombat'], ['opt-ambient', 'ambient']].forEach(([id, key]) => {
      const el = $(id);
      if (!el) return;
      el.checked = Boolean(FX.settings[key]);
      el.addEventListener('change', () => { FX.unlock(); FX.set(key, el.checked); if (key === 'sfx' && el.checked) FX.play('click'); });
    });

    // diálogo: Esc fecha como "dismiss"
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this._dialogResolve) this._closeDialog(this._dialogDismiss);
    });
  },

  // ==========================================================================
  // TEMA / TELAS
  // ==========================================================================
  applyFactionTheme(factionId) {
    document.body.classList.remove('faction-vampire', 'faction-werewolf');
    document.body.classList.add(`faction-${factionId}`);
  },
  showFactionScreen() { $('faction-screen').classList.remove('hidden'); $('app').classList.add('hidden'); },
  hideFactionScreen() { $('faction-screen').classList.add('hidden'); $('prologue-screen')?.classList.add('hidden'); $('app').classList.remove('hidden'); },
  setOnboardMsg(text) { const el = $('onboard-cloud-msg'); if (el) el.textContent = text || ''; },

  triggerPulse(elementId, cssClass = 'pulse-highlight') {
    const el = $(elementId);
    if (!el) return;
    el.classList.remove(cssClass);
    void el.offsetWidth;
    el.classList.add(cssClass);
  },

  /** Prólogo com efeito de máquina de escrever; depois cria o personagem. */
  showPrologue(faction, name) {
    const screen = $('prologue-screen');
    if (!screen) { this.cb.onCreateChar(faction, name); return; }
    const p = Narrative.getPrologue(faction);
    const lines = (p.lines || p.paragraphs || (Array.isArray(p) ? p : [String(p.text || '')])).map(String);
    const title = p.title || (faction === 'vampire' ? 'A Sede Desperta' : 'A Lua Chama');
    $('prologue-title').textContent = title;
    const body = $('prologue-text');
    body.textContent = '';
    const btn = $('btn-prologue-go');
    btn.textContent = 'Pular';
    screen.classList.remove('hidden');
    $('faction-screen').classList.add('hidden');

    const full = lines.join('\n\n').replace(/\{name\}/g, name);
    let i = 0, timer = null;
    const animate = FX.settings.animateCombat;
    const finish = () => { clearInterval(timer); timer = null; body.textContent = full; btn.textContent = 'Começar a jornada'; btn.dataset.done = '1'; };
    if (!animate) finish();
    else timer = setInterval(() => { i += 2; body.textContent = full.slice(0, i); if (i >= full.length) finish(); }, 28);
    btn.dataset.done = animate ? '' : '1';
    btn.onclick = () => {
      if (!btn.dataset.done) { finish(); return; }
      screen.classList.add('hidden');
      this.cb.onCreateChar(faction, name);
    };
  },

  // ==========================================================================
  // DIÁLOGOS
  // ==========================================================================
  dialog({ title, html, buttons, dismissValue = null }) {
    return new Promise(resolve => {
      if (this._dialogResolve) this._closeDialog(this._dialogDismiss);
      $('dialog-title').textContent = title || '';
      $('dialog-body').innerHTML = html || '';
      const box = $('dialog-buttons');
      box.innerHTML = '';
      (buttons || []).forEach(b => {
        const el = document.createElement('button');
        el.className = `btn btn-block ${b.variant === 'primary' ? 'btn-primary' : ''} ${b.variant === 'danger' ? 'btn-danger' : ''}`;
        el.textContent = b.label;
        el.addEventListener('click', () => this._closeDialog(b.value));
        box.appendChild(el);
      });
      this._dialogResolve = resolve;
      this._dialogDismiss = dismissValue;
      $('dialog-modal').classList.remove('hidden');
      box.querySelector('button')?.focus();
    });
  },
  _closeDialog(value) {
    const r = this._dialogResolve;
    this._dialogResolve = null;
    $('dialog-modal').classList.add('hidden');
    if (r) r(value);
  },
  confirm({ title, html, okLabel = 'Confirmar', cancelLabel = 'Cancelar', danger = false }) {
    return this.dialog({
      title, html,
      buttons: [{ label: cancelLabel, value: false }, { label: okLabel, value: true, variant: danger ? 'danger' : 'primary' }],
      dismissValue: false
    });
  },
  syncChoiceDialog(decision, reasonText) {
    const card = (label, s, rec) => `
      <div class="sync-card ${rec ? 'recommended' : ''}">
        <div class="sync-card-title">${label}${rec ? ' <span class="sync-rec">sugerido</span>' : ''}</div>
        <div><strong>${escapeHtml(s.name)}</strong> • Nv ${s.level}${s.prestige ? ` • ${s.prestige} Despertar(es)` : ''}</div>
        <div class="sync-sub">Abismo: ${s.clearedFloors} andares • Abates: ${fmt(s.kills)}</div>
        <div class="sync-sub">${s.updatedAt ? new Date(s.updatedAt).toLocaleString('pt-BR') : 'sem data'}</div>
      </div>`;
    return this.dialog({
      title: 'Dois heróis encontrados',
      html: `<p>${escapeHtml(reasonText || '')}</p>
             <div class="sync-grid">${card('Neste aparelho', decision.L, decision.recommended === 'local')}${card('Na nuvem', decision.R, decision.recommended === 'cloud')}</div>
             <p class="sync-sub">Nada será sobrescrito sem a sua escolha.</p>`,
      buttons: [
        { label: 'Usar o da nuvem', value: 'cloud', variant: decision.recommended === 'cloud' ? 'primary' : '' },
        { label: 'Manter o deste aparelho', value: 'local', variant: decision.recommended === 'local' ? 'primary' : '' },
        { label: 'Decidir depois', value: 'later' }
      ],
      dismissValue: 'later'
    });
  },

  // ==========================================================================
  // TOASTS (fila)
  // ==========================================================================
  showToast(msg) {
    this._toastQueue.push(String(msg));
    if (this._toastQueue.length > 4) this._toastQueue.shift();
    if (!this._toastBusy) this._nextToast();
  },
  _nextToast() {
    const toast = $('toast');
    const msg = this._toastQueue.shift();
    if (!msg) { this._toastBusy = false; return; }
    this._toastBusy = true;
    toast.textContent = msg;
    toast.classList.add('show');
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => this._nextToast(), 220);
    }, Math.min(4200, 1800 + msg.length * 28));
  },

  showOfflineModal(html) {
    $('offline-modal-text').innerHTML = html;
    $('offline-modal').classList.remove('hidden');
  },

  // ==========================================================================
  // RENDER GERAL
  // ==========================================================================
  freezeHeader() { this._headerFrozen = true; },
  unfreezeHeader() { this._headerFrozen = false; this.updateHeader(); },

  renderAll() {
    if (!StateManager.state?.created) return;
    if (!this._headerFrozen) this.updateHeader();
    this.renderTab(this.activeTab);
  },
  renderTabIfActive(tabId) { if (this.activeTab === tabId) this.renderTab(tabId); },

  renderTab(tabId) {
    if (!StateManager.state?.created) return;
    const s = StateManager.state;
    switch (tabId) {
      case 'tab-character': this.renderHeroTab(); break;
      case 'tab-hunt': this.renderHuntSection(); break;
      case 'tab-work': this.renderDomainSection(); break;
      case 'tab-prestige': this.renderPrestigeSection(); break;
      case 'tab-market': this.renderMarketSection(); break;
      case 'tab-settings': this.renderSettingsSection(); break;
      default: break;
    }
    void s;
    this.applyNeeds();
  },

  updateHeader() {
    const state = StateManager.state;
    if (!state?.created) return;
    const f = GameConfig.factions[state.faction];
    const eff = Formulas.getEffectiveStats(state);
    const combat = Formulas.getCombatProfile(eff, state.level, state);
    const maxEnergy = Formulas.getMaxEnergy(state);
    const info = WorldSystems.getMoonInfo();
    const moon = info.phase;

    const tone = state.faction === 'werewolf' ? 'amber' : 'crimson';
    const avatarKey = `${f.iconKey || state.faction}|${tone}`;
    if (this._avatarKey !== avatarKey) {
      $('ui-avatar').innerHTML = iconHTML(f.iconKey || `factions.${state.faction}`, { size: 'md', tone, glow: true });
      this._avatarKey = avatarKey;
    }
    $('ui-name').textContent = state.name;
    const title = Narrative.getTitle(state.lifetime);
    const awaken = state.prestige.count > 0 ? ` • ${iconHTML('nav.prestige', { size: 'xs', tone: 'soul' })} ${state.prestige.count}` : '';
    const chal = state.challenges?.active ? ` • ${iconHTML('subtabs.challenges', { size: 'xs', tone: 'crimson' })}` : '';
    const sub = `Nv ${state.level} • ${escapeHtml(f.name)}${awaken}${chal}${title ? `<br><em class="char-title">${escapeHtml(title)}</em>` : ''}`;
    if (this._subKey !== sub) { $('ui-subtitle').innerHTML = sub; this._subKey = sub; }

    const mins = Math.max(0, Math.ceil(info.msLeft / 60000));
    const left = mins >= 60 ? `${Math.floor(mins / 60)}h${pad(mins % 60)}` : `${mins}min`;
    const moonHtml = `${iconHTML(moon.iconKey || `moon.${moon.id}`, { size: 'sm', tone: 'moon', glow: moon.id === 'full_moon' })} <span>${escapeHtml(moon.name)}</span> <small class="moon-left">${left}</small>`;
    if (this._moonKey !== moonHtml) {
      const badge = $('ui-moon-badge');
      badge.innerHTML = moonHtml;
      badge.title = `${moon.desc} Próxima: ${info.next.name}.`;
      this._moonKey = moonHtml;
    }

    $('ui-gold').textContent = fmt(state.gold);
    $('ui-xp').textContent = `${fmt(state.xp)}/${fmt(Formulas.xpToNextLevel(state.level))}`;
    $('ui-hp').textContent = `${fmt(state.currentHp)}/${fmt(combat.maxHp)}`;
    $('ui-energy').textContent = `${Math.floor(state.currentEnergy)}/${maxEnergy}`;

    const banner = $('active-challenge-banner');
    if (state.challenges?.active) {
      const ch = GameConfig.prestige.challenges[state.challenges.active];
      banner.classList.remove('hidden');
      banner.innerHTML = `${iconHTML('subtabs.challenges', { size: 'xs', tone: 'crimson' })} <strong>Desafio Ativo: ${escapeHtml(ch.name)}</strong> — ${escapeHtml(ch.restrictionDesc)} (Meta: ${escapeHtml(ch.goalDesc)})`;
    } else banner.classList.add('hidden');
  },

  // ==========================================================================
  // TICK (1s) — só números, barras e estado de botões
  // ==========================================================================
  tick() {
    const state = StateManager.state;
    if (!state?.created) return;
    if (!this._headerFrozen) this.updateHeader();
    const now = Date.now();

    if (this.activeTab === 'tab-work') {
      this.updateWorkPanel();
      if (state.expedition) this.updateExpeditionPanel(now);
    }
    if (this.activeTab === 'tab-hunt' && this.subtab.hunt === 'hunt') this.updateBossButton();
    if (this.activeTab === 'tab-hunt' && this.subtab.hunt === 'arena') this.updateArenaClock();
    if (this.activeTab === 'tab-character') this.updateHeroDerived();
    if (this.activeTab === 'tab-settings' && this.subtab.settings === 'backup') this.updateCloudCard();
    this.applyNeeds();
  },

  /** Reavalia disponibilidade de botões marcados com data-need-*. */
  applyNeeds() {
    const s = StateManager.state;
    if (!s) return;
    const res = { gold: s.gold, scrap: s.materials.scrap, energy: s.currentEnergy, essence: s.prestige.essence, shards: s.materials.lunarShards };
    const idle = s.activity.type === 'idle';
    document.querySelectorAll('[data-need]').forEach(el => {
      let ok = el.dataset.hard !== '1';
      if (ok && el.dataset.idle === '1' && !idle) ok = false;
      if (ok) {
        for (const k of Object.keys(res)) {
          const need = el.dataset[`need${k[0].toUpperCase()}${k.slice(1)}`];
          if (need !== undefined && res[k] < Number(need)) { ok = false; break; }
        }
      }
      if (el.disabled === ok) el.disabled = !ok;
    });
  },

  // ==========================================================================
  // SUB-ABAS
  // ==========================================================================
  _applySubtabs(tab) {
    const p = PREFIX[tab];
    SUBTABS[tab].forEach(sub => {
      $(`subtab-${p}-${sub}`)?.classList.toggle('btn-primary', this.subtab[tab] === sub);
      const panel = $(`panel-${p}-${sub}`);
      if (panel) panel.style.display = this.subtab[tab] === sub ? 'block' : 'none';
    });
  },

  // ==========================================================================
  // HERÓI
  // ==========================================================================
  renderHeroTab() {
    const state = StateManager.state;
    const f = GameConfig.factions[state.faction];
    const eff = Formulas.getEffectiveStats(state);
    const bare = state.challenges?.active === 'bare_hands';

    const equip = $('equipped-slots');
    equip.innerHTML = '';
    ['weapon', 'armor', 'relic'].forEach(slot => {
      const locked = bare && (slot === 'weapon' || slot === 'relic');
      const item = state.equipment[slot];
      const box = document.createElement('div');
      box.className = `equip-slot-box ${locked ? 'locked' : ''}`;
      if (item) {
        const runes = (item.runes || []).map(rId => {
          const m = GameConfig.runeCatalog.find(r => r.id === rId);
          return m ? iconHTML(m.iconKey, { size: 'xs', tone: 'soul' }) : '';
        }).join('');
        const tags = `${item.upgradeLevel > 0 ? ` +${item.upgradeLevel}` : ''}${item.temper > 0 ? ' ☾'.repeat(item.temper) : ''}`;
        box.innerHTML = `
          <div class="equip-slot-label">${SLOT_NAMES[slot]}</div>
          <div class="rarity-${escapeHtml(item.rarity)} equip-name">${iconHTML(itemIcon(item), { size: 'sm', active: true })} ${escapeHtml(item.name)}${tags}</div>
          <div class="equip-stats">${this.formatStatsInline(WorldSystems.getItemEffectiveStats(item))} ${runes}</div>
          <button class="btn btn-sm equip-btn" data-unequip="${slot}">Tirar</button>`;
        box.querySelector('[data-unequip]').addEventListener('click', (ev) => { ev.stopPropagation(); this.cb.onUnequipItem(slot); });
      } else {
        box.innerHTML = `
          <div class="equip-slot-label">${SLOT_NAMES[slot]} ${locked ? iconHTML('actions.lock', { size: 'xs', tone: 'crimson' }) : ''}</div>
          <div class="equip-empty">${locked ? 'Bloqueado' : 'Vazio'}</div>`;
      }
      equip.appendChild(box);
    });

    $('ui-faction-bonus').textContent = f.bonusDesc;
    const list = $('stats-list');
    list.innerHTML = '';
    STAT_META.forEach(meta => {
      const base = state.stats[meta.key];
      const cost = Formulas.statUpgradeCost(base, state);
      const diff = eff[meta.key] - base;
      const row = document.createElement('div');
      row.className = 'stat-row';
      row.innerHTML = `
        <div class="stat-info">
          <h4>${iconHTML(meta.iconKey, { size: 'sm', tone: meta.tone })} ${meta.label}: <span class="stat-val">${fmt(base)}</span>
            ${diff > 0 ? `<small class="pos">(+${fmt(diff)})</small>` : ''}</h4>
          <p>${meta.desc}</p>
        </div>
        <button class="btn btn-gold btn-sm" data-need data-idle="1" data-need-gold="${cost}">+1 (${fmt(cost)} ${gold()})</button>`;
      row.querySelector('button').addEventListener('click', () => this.cb.onUpgradeStat(meta.key));
      list.appendChild(row);
    });

    const info = WorldSystems.getMoonInfo();
    const m = info.phase;
    $('ui-moon-detail').innerHTML = `${iconHTML(m.iconKey || `moon.${m.id}`, { size: 'sm', tone: 'moon' })} <strong>${escapeHtml(m.name)}:</strong> ${escapeHtml(m.desc)}
      <div class="moon-lore"><em>${escapeHtml(Narrative.moonLore(m.id))}</em></div>
      <div class="moon-next">Próxima fase: <strong>${escapeHtml(info.next.name)}</strong> em <span id="ui-moon-countdown"></span></div>`;
    this.updateHeroDerived();
  },

  updateHeroDerived() {
    const state = StateManager.state;
    const eff = Formulas.getEffectiveStats(state);
    const c = Formulas.getCombatProfile(eff, state.level, state);
    const set = (id, v) => { const el = $(id); if (el && el.textContent !== v) el.textContent = v; };
    set('ui-derived-dmg', `${fmt(c.minDmg)}-${fmt(c.maxDmg)}`);
    set('ui-derived-def', fmt(c.armor));
    set('ui-derived-dodge', `${(c.dodgeChance * 100).toFixed(1)}%`);
    set('ui-derived-crit', `${(c.critChance * 100).toFixed(1)}% (${(c.critDamageMult * 100).toFixed(0)}%)`);
    const cd = $('ui-moon-countdown');
    if (cd) cd.textContent = hms(Math.max(0, Math.floor(WorldSystems.getMoonInfo().msLeft / 1000)));
  },

  // ==========================================================================
  // COMBATE / ABISMO / BESTIÁRIO / MISSÕES
  // ==========================================================================
  renderHuntSection() {
    this._applySubtabs('hunt');
    const state = StateManager.state;
    const sub = this.subtab.hunt;
    const cost = GameConfig.curves.huntEnergyCost;

    if (sub === 'hunt') {
      $('ui-hunt-cost').innerHTML = `Custo: ${cost} ${iconHTML('stats.energy', { size: 'xs', tone: 'energy' })}`;
      const list = $('hunt-targets-list');
      list.innerHTML = '';
      (this.game.huntTargets || []).forEach(t => {
        const card = document.createElement('div');
        card.className = 'target-card';
        card.innerHTML = `
          <div>
            <div class="target-name">${iconHTML(t.iconKey || 'combat.target', { size: 'sm' })} ${escapeHtml(t.name)} <span class="target-tier">${escapeHtml(t.tier)}</span>${t.affix ? ` <span class="target-affix">${escapeHtml(t.affix)}</span>` : ''}</div>
            <div class="target-sub">Nv ${t.level} (${escapeHtml(t.difficultyLabel)}) • FOR ${fmt(t.stats.strength)} | DEF ${fmt(t.stats.defense)} | AGI ${fmt(t.stats.agility)} | VIT ${fmt(t.stats.vitality)}</div>
          </div>
          <button class="btn btn-primary btn-sm" data-need data-idle="1" data-need-energy="${cost}">${iconHTML('nav.hunt', { size: 'xs' })} Caçar</button>`;
        card.querySelector('button').addEventListener('click', () => this.cb.onHuntTarget(t));
        list.appendChild(card);
      });
      $('btn-auto-hunt').dataset.need = '1';
      $('btn-auto-hunt').dataset.idle = '1';
      $('btn-auto-hunt').dataset.needEnergy = String(cost);
      $('btn-fight-boss').dataset.need = '1';
      $('btn-fight-boss').dataset.idle = '1';
      $('btn-fight-boss').dataset.needEnergy = String(GameConfig.curves.bossEnergyCost);
      this.renderBossInfo();
      this.updateBossButton();
      this.renderNemesis();
    } else if (sub === 'abyss') {
      this.renderAbyss();
    } else if (sub === 'arena') {
      this.renderArena();
    } else if (sub === 'bestiary') {
      $('bestiary-list').innerHTML = ABYSS_SPECIES.map(sp => {
        const kills = state.bestiary[sp.id] || 0;
        const next = BESTIARY_MILESTONES.find(m => kills < m) || BESTIARY_MILESTONES[BESTIARY_MILESTONES.length - 1];
        const tiers = BESTIARY_MILESTONES.filter(m => kills >= m).length;
        const pct = Math.min(100, Math.floor((kills / next) * 100));
        return `
          <div class="target-card col">
            <div class="row-between"><strong>${iconHTML(sp.iconKey, { size: 'sm', tone: 'soul' })} ${escapeHtml(sp.name)} (Rank ${tiers}/${BESTIARY_MILESTONES.length})</strong>
              <span>${fmt(kills)} / ${fmt(next)}</span></div>
            <div class="target-sub pos">${escapeHtml(sp.desc)}</div>
            <div class="progress-track tight"><div class="progress-fill" style="width:${pct}%"></div></div>
          </div>`;
      }).join('');
    } else {
      const q = $('quests-list');
      q.innerHTML = '';
      state.quests.forEach((quest, idx) => {
        const done = quest.progress >= quest.target;
        const pct = Math.min(100, Math.floor((quest.progress / quest.target) * 100));
        const row = document.createElement('div');
        row.className = 'target-card col';
        row.innerHTML = `
          <div class="row-between">
            <strong>${iconHTML(quest.iconKey || 'subtabs.quests', { size: 'sm', tone: 'gold' })} ${escapeHtml(quest.title)}</strong>
            <span class="gold-text">+${fmt(quest.rewardGold)} ${gold()} +${fmt(quest.rewardXp)} XP</span>
          </div>
          <div class="target-sub">${escapeHtml(quest.desc)} (${fmt(Math.min(quest.progress, quest.target))}/${fmt(quest.target)})</div>
          <div class="row-gap">
            <div class="progress-track tight grow"><div class="progress-fill" style="width:${pct}%"></div></div>
            <button class="btn btn-sm ${done ? 'btn-primary' : ''}" ${done ? '' : 'disabled'}>${done ? 'Coletar' : `${pct}%`}</button>
          </div>`;
        row.querySelector('button').addEventListener('click', () => this.cb.onClaimQuest(idx));
        q.appendChild(row);
      });
    }
  },

  // ==========================================================================
  // ARENA NOTURNA
  // ==========================================================================
  updateArenaClock() {
    const el = $('ui-arena-season');
    if (!el) return;
    const left = Math.max(0, Math.floor((Arena.seasonEndsAt(Date.now()) - Date.now()) / 1000));
    const d = Math.floor(left / 86400);
    const txt = `Temporada termina em ${d > 0 ? `${d}d ` : ''}${hms(left % 86400)}`;
    if (el.textContent !== txt) el.textContent = txt;
  },

  renderArena() {
    const s = StateManager.state;
    const a = s.arena;
    const now = Date.now();
    Arena.rolloverDay(a, now);
    const phase = WorldSystems.getCurrentMoonPhase(now);
    const fx = Arena.moonEffect(s.faction, phase.id);
    const foe = GameConfig.factions[Arena.rivalFaction(s.faction)];
    const limit = Arena.dailyLimit(s.faction, phase.id);
    const left = Math.max(0, limit - a.attacksUsed);
    const locked = s.level < Arena.minLevel;
    const rivals = Arena.currentRivals(s, now);
    const stand = Arena.standings(a, rivals, s.name, s.level);
    const me = stand.find(e => e.isPlayer);
    const eff = Formulas.getEffectiveStats(s);
    const shield = Arena.isShielded(a, now) ? Math.ceil((a.shieldUntil - now) / 60000) : 0;
    this.updateArenaClock();

    const fxClass = fx.kind === 'favored' ? 'pos' : (fx.kind === 'opposed' ? 'neg' : 'muted');
    $('ui-arena-summary').innerHTML = locked
      ? `<p class="warn-line">A Arena abre no nível ${Arena.minLevel}. Continue caçando nas sombras.</p>`
      : `<div class="arena-stats">
           <div>Glória<strong>${fmt(a.rating)}</strong></div>
           <div>Posição<strong>#${me.rank}/${stand.length}</strong></div>
           <div>Ataques hoje<strong>${left}/${limit}</strong></div>
           <div>Vitórias<strong>${fmt(s.lifetime.arenaWins)}</strong></div>
         </div>
         <p class="target-sub">Você enfrenta <strong>${escapeHtml(foe.name)}s</strong> do servidor Vale das Sombras. Eles também invadem o seu covil (no máx. ${Arena.maxInvasionsPerDay} por dia).</p>
         ${shield ? `<p class="target-sub pos">Escudo sombrio ativo por mais ${shield} min (sem invasões).</p>` : ''}
         ${a.lastSeason ? `<p class="target-sub">Última temporada: posição #${a.lastSeason.rank}${a.lastSeason.reward ? ` • +${a.lastSeason.reward.shards} Frag. Lunares` : ''}.</p>` : ''}`;
    $('ui-arena-moon').innerHTML = `${iconHTML(phase.iconKey || `moon.${phase.id}`, { size: 'sm', tone: 'moon' })} <strong>${escapeHtml(phase.name)}:</strong> <span class="${fxClass}">${escapeHtml(fx.text)}</span>`;

    const box = $('arena-ranking');
    box.innerHTML = '';
    const attackBlocked = locked || left <= 0;
    stand.forEach(e => {
      const row = document.createElement('div');
      row.className = `arena-row ${e.isPlayer ? 'me' : ''}`;
      if (e.isPlayer) {
        row.innerHTML = `<span class="arena-pos">#${e.rank}</span><div class="grow"><strong>${escapeHtml(e.name)} (você)</strong><div class="target-sub">Nv ${e.level} • Glória ${fmt(e.rating)}</div></div>`;
      } else {
        const r = rivals.find(x => x.id === e.id);
        const diff = Arena.difficulty(eff, r);
        row.innerHTML = `
          <span class="arena-pos">#${e.rank}</span>
          <div class="grow"><strong>${escapeHtml(e.name)}</strong> <span class="arena-clan">${escapeHtml(e.clan)}</span>
            <div class="target-sub">Nv ${e.level} • ${escapeHtml(r.archetypeLabel)} • Glória ${fmt(e.rating)} • <span class="diff-${diff.id}">${diff.label}</span></div></div>
          <button class="btn btn-primary btn-sm" data-need data-idle="1" ${attackBlocked ? 'data-hard="1"' : ''}>Atacar</button>`;
        row.querySelector('button').addEventListener('click', () => this.cb.onArenaAttack(e.id));
      }
      box.appendChild(row);
    });
    const meRow = box.querySelector('.arena-row.me');
    if (meRow) box.scrollTop = Math.max(0, meRow.offsetTop - box.clientHeight / 2);

    const log = [...a.log].reverse();
    $('arena-log').innerHTML = log.length === 0
      ? '<p class="muted center">Nenhum duelo registrado ainda.</p>'
      : log.map(e => {
        const when = new Date(e.t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        const verb = e.kind === 'attack'
          ? (e.won ? 'Você derrotou' : 'Você perdeu para')
          : (e.won ? 'Você repeliu a invasão de' : 'Invadido por');
        const gold = e.gold ? ` • ${e.gold > 0 ? '+' : ''}${fmt(e.gold)} Ouro` : '';
        return `<div class="arena-log-row ${e.won ? 'win' : 'lose'}"><span class="muted small">${when}</span> ${verb} <strong>${escapeHtml(e.rival)}</strong> • Glória <span class="${e.delta >= 0 ? 'pos' : 'neg'}">${e.delta >= 0 ? '+' : ''}${e.delta}</span>${gold} <span class="muted small">(${escapeHtml(e.moon)})</span></div>`;
      }).join('');
  },

  renderNemesis() {
    const state = StateManager.state;
    const card = $('nemesis-card');
    const nem = state.nemesis;
    card.classList.toggle('hidden', !nem);
    if (!nem) return;
    const e = Nemesis.generateEnemy(nem, state.level);
    const cost = Nemesis.energyCost();
    $('ui-nemesis-info').innerHTML = `
      <strong class="nemesis-name">${iconHTML(nem.iconKey, { size: 'sm', tone: 'crimson', glow: true })} ${escapeHtml(nem.name)}, ${escapeHtml(nem.epithet)} (Nv ${e.level})</strong>
      <div class="target-sub">Derrotou você ${nem.wins} vez(es) • FOR ${fmt(e.stats.strength)} | DEF ${fmt(e.stats.defense)} | VIT ${fmt(e.stats.vitality)}</div>
      <div class="target-sub">Cada nova derrota o fortalece (até ${Nemesis.maxWins}). Vencê-lo rende ouro triplo, Sucata, Frag. Lunares e equipamento ${nem.wins >= 5 ? 'Épico' : 'Raro'}.</div>`;
    const btn = $('btn-fight-nemesis');
    btn.dataset.need = '1'; btn.dataset.idle = '1'; btn.dataset.needEnergy = String(cost);
    btn.innerHTML = `${iconHTML('nav.hunt', { size: 'sm' })} Enfrentar (${cost} ${iconHTML('stats.energy', { size: 'xs', tone: 'energy' })})`;
  },

  renderHall() {
    const hall = StateManager.state.hall || [];
    const b = Hall.bests(hall);
    const dur = (sec) => sec <= 0 ? '—' : (sec >= 86400 ? `${Math.floor(sec / 86400)}d ${Math.floor((sec % 86400) / 3600)}h` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}min`);
    $('hall-summary').innerHTML = hall.length === 0
      ? '<p class="muted center">Nenhuma vida registrada ainda. Desperte pela primeira vez para entrar no Hall.</p>'
      : `<div class="hall-bests">
           <div>Vidas<strong>${b.lives}</strong></div>
           <div>Maior nível<strong>${b.bestLevel}</strong></div>
           <div>Mais fundo<strong>Andar ${b.deepest}</strong></div>
           <div>Mais veloz<strong>${dur(b.fastestSec)}</strong></div>
         </div>`;
    $('hall-list').innerHTML = [...hall].reverse().map(e => {
      const ch = e.challenge ? GameConfig.prestige.challenges[e.challenge] : null;
      return `
        <div class="target-card col hall-entry">
          <div class="row-between">
            <strong>${iconHTML(`factions.${e.faction}`, { size: 'sm', tone: e.faction === 'werewolf' ? 'amber' : 'crimson' })} #${e.cycle} • ${escapeHtml(e.name)}</strong>
            <span class="muted small">${e.at ? new Date(e.at).toLocaleDateString('pt-BR') : ''}</span>
          </div>
          ${e.title ? `<div class="char-title">«${escapeHtml(e.title)}»</div>` : ''}
          <div class="target-sub">Nv ${e.level} • Abismo ${e.floors} • Chefes ${e.bosses} • Vida: ${dur(e.lifeSec)} • +${fmt(e.essence)} Essências</div>
          ${ch ? `<div class="warn-line">Sob desafio: ${escapeHtml(ch.name)}</div>` : ''}
        </div>`;
    }).join('');
  },

  renderBossInfo() {
    const boss = this.game.currentBoss;
    if (!boss) return;
    const state = StateManager.state;
    $('ui-boss-info').innerHTML = `
      <strong class="boss-name">${iconHTML(boss.iconKey || 'combat.boss', { size: 'sm', tone: 'gold', glow: true })} ${escapeHtml(boss.name)} (Nv ${boss.level})</strong>
      <div class="target-sub">${escapeHtml(boss.title || '')} • Derrotados: ${state.bossesDefeated}</div>`;
  },

  updateBossButton() {
    const state = StateManager.state;
    const btn = $('btn-fight-boss');
    if (!btn || !this.game.currentBoss) return;
    const cost = GameConfig.curves.bossEnergyCost;
    const nowSec = Math.floor(Date.now() / 1000);
    const cd = Math.max(0, (state.lastBossAttempt + GameConfig.curves.bossCooldownSec) - nowSec);
    const key = cd > 0 ? `cd${Math.ceil(cd / 60)}` : 'ready';
    btn.dataset.hard = cd > 0 ? '1' : '0';
    if (btn.dataset.key !== key) {
      btn.dataset.key = key;
      btn.innerHTML = cd > 0
        ? `${iconHTML('actions.lock', { size: 'sm', disabled: true })} Recarga (${Math.ceil(cd / 60)}m)`
        : `${iconHTML('combat.boss', { size: 'sm', tone: 'gold' })} Desafiar Chefe (${cost} ${iconHTML('stats.energy', { size: 'xs', tone: 'energy' })})`;
    }
    if (cd > 0 && !btn.disabled) btn.disabled = true;
  },

  renderAbyss() {
    const state = StateManager.state;
    const a = state.abyss;
    const enemy = AbyssEngine.generateFloorEnemy(a.floor);
    const zone = AbyssEngine.getZone(a.floor);
    const cleared = WorldSystems.getClearedFloors(a);
    const isFrontier = a.floor >= a.maxFloor;
    $('ui-abyss-floor').textContent = `Andar ${a.floor} • Limite: ${a.maxFloor}`;
    const zoneEl = $('ui-abyss-zone');
    if (zoneEl) zoneEl.innerHTML = `<strong>${escapeHtml(zone.name)}</strong> <span class="moon-lore">${escapeHtml(zone.lore)}</span>`;
    $('ui-abyss-enemy').innerHTML = `
      <div class="abyss-enemy-name ${enemy.isBoss ? 'is-boss' : ''}">
        ${iconHTML(enemy.iconKey, { size: 'sm', tone: enemy.isBoss ? 'gold' : 'soul', glow: Boolean(enemy.isBoss) })} ${escapeHtml(enemy.name)}
      </div>
      <div class="target-sub">FOR ${fmt(enemy.stats.strength)} | DEF ${fmt(enemy.stats.defense)} | VIT ${fmt(enemy.stats.vitality)}</div>
      ${enemy.mechanic ? `<div class="mech-line">${iconHTML('combat.warning', { size: 'xs', tone: 'amber' })} ${escapeHtml(enemy.mechanic.name)}: ${escapeHtml(enemy.mechanic.desc)}</div>` : ''}
      <div class="target-sub">${isFrontier ? 'Fronteira: vencer avança o Abismo.' : `Andar já superado — apenas farm (limpos: ${cleared}).`}</div>`;
    const prev = $('btn-abyss-prev'), next = $('btn-abyss-next'), top = $('btn-abyss-top');
    if (prev) prev.disabled = a.floor <= 1;
    if (next) next.disabled = a.floor >= a.maxFloor;
    if (top) top.disabled = a.floor >= a.maxFloor;
    $('btn-fight-abyss').dataset.need = '1';
    $('btn-fight-abyss').dataset.idle = '1';
  },

  // ==========================================================================
  // DOMÍNIO
  // ==========================================================================
  renderDomainSection() {
    this._applySubtabs('work');
    const state = StateManager.state;
    if (this.subtab.work === 'work') {
      this.updateWorkPanel(true);
      $('ui-passive-income').textContent = `Renda: +${fmt(Formulas.getPassiveGoldPerHour(state))} Ouro/h`;
      const h = $('hideout-list');
      h.innerHTML = '';
      Object.values(GameConfig.hideoutBuildings).forEach(b => {
        const lvl = state.hideout[b.id] || 0;
        const isMax = lvl >= b.maxLevel;
        const cost = Formulas.hideoutUpgradeCost(b.id, lvl, state);
        const row = document.createElement('div');
        row.className = 'hideout-row';
        row.innerHTML = `
          <div>
            <strong>${iconHTML(b.iconKey, { size: 'sm', tone: 'amber', active: lvl > 0 })} ${escapeHtml(b.name)} <span class="accent">Nv ${lvl}/${b.maxLevel}</span></strong>
            <p>${escapeHtml(b.desc)}</p>
          </div>
          <button class="btn btn-gold btn-sm" data-need ${isMax ? 'data-hard="1"' : ''} data-need-gold="${cost}">${isMax ? 'MÁX' : `${fmt(cost)} ${gold()}`}</button>`;
        row.querySelector('button').addEventListener('click', () => this.cb.onUpgradeHideout(b.id));
        h.appendChild(row);
      });
      return;
    }

    // clã
    const maxSlots = WorldSystems.getMaxClanSlots(state);
    const recruitCost = WorldSystems.getRecruitCost(state.followers.length);
    const full = state.followers.length >= maxSlots;
    $('ui-clan-slots').textContent = `${state.followers.length}/${maxSlots} Seguidores`;
    const rec = $('btn-recruit-follower');
    rec.dataset.need = '1';
    rec.dataset.needGold = String(recruitCost);
    rec.dataset.hard = (full || state.expedition) ? '1' : '0';
    rec.innerHTML = full ? 'Clã Cheio' : `Recrutar (${fmt(recruitCost)} ${gold()})`;

    const now = Date.now();
    const fl = $('followers-list');
    fl.innerHTML = '';
    if (state.followers.length === 0) fl.innerHTML = '<p class="muted">Nenhum seguidor recrutado.</p>';
    state.followers.forEach(fol => {
      const injured = WorldSystems.isFollowerInjured(fol, now);
      const sel = this.selectedSquad.has(fol.uid);
      if (injured && sel) this.selectedSquad.delete(fol.uid);
      const cls = GameConfig.followerClasses[fol.classId];
      const remMin = injured ? Math.ceil((fol.injuredUntil - now) / 60000) : 0;
      const row = document.createElement('div');
      row.className = 'target-card';
      if (sel && !injured) row.style.borderColor = 'var(--accent-primary)';
      row.innerHTML = `
        <div>
          <strong class="rarity-${escapeHtml(fol.rarity)}">${iconHTML(fol.iconKey || cls?.iconKey || 'domain.scout', { size: 'sm', active: sel })} ${escapeHtml(fol.name)} (${escapeHtml(fol.className)})
            ${injured ? `<span class="injured-tag">ferido • ${remMin}min</span>` : ''}</strong>
          <div class="target-sub">Poder: ${WorldSystems.calculateFollowerPower(fol)} • ${escapeHtml(cls?.bonusDesc || '')}</div>
        </div>
        <button class="btn btn-sm ${sel ? 'btn-primary' : ''}" ${(state.expedition || injured) ? 'disabled' : ''}>
          ${fol.onExpedition ? 'Em Missão' : (injured ? 'Ferido' : (sel ? `${iconHTML('actions.check', { size: 'xs' })} Esquadrão` : 'Escalar'))}
        </button>`;
      row.querySelector('button').addEventListener('click', () => {
        if (this.selectedSquad.has(fol.uid)) this.selectedSquad.delete(fol.uid);
        else if (this.selectedSquad.size < GameConfig.curves.maxSquadSize) this.selectedSquad.add(fol.uid);
        else this.showToast(`Máximo de ${GameConfig.curves.maxSquadSize} seguidores por esquadrão!`);
        this.renderDomainSection();
        this.applyNeeds();
      });
      fl.appendChild(row);
    });

    if (state.expedition) {
      $('expedition-setup').style.display = 'none';
      $('expedition-active').style.display = 'block';
      this.updateExpeditionPanel(Date.now());
    } else {
      $('expedition-setup').style.display = 'block';
      $('expedition-active').style.display = 'none';
      const rc = $('expedition-regions');
      rc.innerHTML = GameConfig.expeditionRegions.map(r => `
        <button class="work-option-btn ${this.selectedExpRegion === r.id ? 'selected' : ''}" data-reg="${escapeHtml(r.id)}">
          <strong>${iconHTML(r.iconKey, { size: 'sm', tone: 'amber', active: this.selectedExpRegion === r.id })} ${escapeHtml(r.name)}</strong>
          <span>Poder Rec.: ${r.reqPower} • ${escapeHtml(r.desc)}</span>
        </button>`).join('');
      rc.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
        this.selectedExpRegion = b.dataset.reg;
        this.renderDomainSection();
      }));
      document.querySelectorAll('.exp-dur-btn').forEach(b => b.classList.toggle('selected', Number(b.dataset.hours) === this.selectedExpHours));
      this.updateSquadInfo();
    }
  },

  updateSquadInfo() {
    const state = StateManager.state;
    const squad = state.followers.filter(f => this.selectedSquad.has(f.uid));
    const power = WorldSystems.calculateSquadPower(squad);
    const region = GameConfig.expeditionRegions.find(r => r.id === this.selectedExpRegion);
    const d = WorldSystems.getExpeditionDurations(this.selectedExpHours, squad);
    const risky = region && squad.length > 0 && power < region.reqPower;
    const back = new Date(Date.now() + d.durationSec * 1000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const hLabel = `${this.selectedExpHours} h`;
    const real = squad.length && d.durationSec !== d.nominalSec
      ? ` (real: ${hms(d.durationSec)} com o bônus do esquadrão)` : '';
    const el = $('ui-squad-power');
    if (el) {
      el.innerHTML = `<div class="exp-picked">Duração selecionada: <strong>${hLabel}</strong> • retorno ≈ ${back}${real}</div>
        Esquadrão: ${squad.length}/${GameConfig.curves.maxSquadSize} • Poder: ${power}${region ? ` / ${region.reqPower}` : ''}
        ${risky ? '<div class="warn-line">Poder abaixo do recomendado: menos recompensa e risco de ferimentos.</div>' : ''}`;
    }
    const b = $('btn-start-expedition');
    if (b) {
      b.disabled = squad.length === 0;
      b.textContent = squad.length === 0 ? 'Escale ao menos 1 seguidor' : `Enviar Esquadrão por ${hLabel}`;
    }
  },

  updateExpeditionPanel(now) {
    const exp = StateManager.state.expedition;
    if (!exp) return;
    const reg = GameConfig.expeditionRegions.find(r => r.id === exp.regionId);
    const elapsed = Math.floor((now - exp.startTime) / 1000);
    const done = elapsed >= exp.durationSec;
    const pct = Math.min(100, Math.floor((elapsed / exp.durationSec) * 100));
    const left = Math.max(0, exp.durationSec - elapsed);
    const html = `<strong>${iconHTML(reg?.iconKey, { size: 'sm', tone: 'amber' })} ${escapeHtml(reg?.name || 'Expedição')}</strong> — ${done ? '<span class="pos">Concluída!</span>' : `${pct}% • ${hms(left)}`}`;
    const st = $('ui-exp-status');
    if (st && st.dataset.k !== html) { st.innerHTML = html; st.dataset.k = html; }
    const bar = $('ui-exp-progress');
    if (bar) bar.style.width = `${pct}%`;
    const claim = $('btn-claim-expedition');
    if (claim) claim.disabled = !done;
  },

  updateWorkPanel(force = false) {
    const state = StateManager.state;
    const rates = Formulas.getWorkHourlyRates(state);
    const rate = `+${fmt(rates.goldPerHour)} Ouro/h • +${fmt(rates.xpPerHour)} XP/h`;
    const rEl = $('ui-work-rate');
    if (rEl.textContent !== rate) rEl.textContent = rate;

    const working = state.activity.type === 'working';
    const setup = $('work-setup-panel'), active = $('work-active-panel');
    setup.style.display = working ? 'none' : 'block';
    active.style.display = working ? 'block' : 'none';
    if (!working) return;
    void force;

    const a = Formulas.calculateWorkAccrued(state, Date.now());
    $('ui-work-pending-gold').textContent = fmt(a.gold);
    $('ui-work-pending-xp').textContent = fmt(a.xp);
    $('ui-work-progress').style.width = `${a.progressPct}%`;
    const label = $('ui-work-mode-label');
    if (state.activity.durationSec > 0) {
      label.innerHTML = a.isFinished
        ? `${iconHTML('actions.check', { size: 'xs', tone: 'gold' })} Concluído!`
        : `${iconHTML('moon.offline', { size: 'xs', tone: 'moon' })} Vigília`;
      $('ui-work-timer').textContent = a.isFinished ? 'Pronto' : hms(Math.max(0, state.activity.durationSec - a.elapsedSec));
    } else {
      label.textContent = a.isFinished ? 'Contínuo (limite de 24h atingido)' : 'Contínuo (∞)';
      $('ui-work-timer').textContent = hms(a.effectiveSec);
    }
  },

  // ==========================================================================
  // DESPERTAR
  // ==========================================================================
  renderPrestigeSection() {
    this._applySubtabs('prestige');
    const state = StateManager.state;
    if (this.subtab.prestige === 'hall') { this.renderHall(); return; }
    const minLvl = GameConfig.prestige.minLevelRequired;
    const gain = Formulas.calculatePrestigeGain(state);
    $('ui-essence-count').textContent = fmt(state.prestige.essence);
    $('ui-awaken-count').textContent = state.prestige.count;
    const btn = $('btn-awaken');
    const locked = state.level < minLvl;
    btn.disabled = locked;
    btn.innerHTML = locked
      ? `${iconHTML('actions.lock', { size: 'sm', disabled: true })} Requer Nível ${minLvl} (Atual: ${state.level})`
      : `${iconHTML('nav.prestige', { size: 'sm', tone: 'soul', glow: true })} Despertar (+${fmt(gain)} Essências)`;

    const list = $('prestige-upgrades-list');
    list.innerHTML = '';
    Object.values(GameConfig.prestige.upgrades).forEach(u => {
      const lvl = state.prestige.upgrades[u.id] || 0;
      const isMax = lvl >= u.maxLevel;
      const cost = Formulas.prestigeUpgradeCost(u.id, lvl);
      const row = document.createElement('div');
      row.className = 'hideout-row';
      row.innerHTML = `
        <div>
          <strong>${iconHTML(u.iconKey, { size: 'sm', tone: 'soul', active: lvl > 0 })} ${escapeHtml(u.name)} <span class="soul-text">Nv ${lvl}/${u.maxLevel}</span></strong>
          <p>${escapeHtml(u.desc)}</p>
        </div>
        <button class="btn btn-sm btn-soul" data-need ${isMax ? 'data-hard="1"' : ''} data-need-essence="${cost}">${isMax ? 'MÁX' : `${cost} ${iconHTML('currency.essence', { size: 'xs', tone: 'soul' })}`}</button>`;
      row.querySelector('button').addEventListener('click', () => this.cb.onBuyPrestigeUpgrade(u.id));
      list.appendChild(row);
    });

    const cl = $('challenges-list');
    cl.innerHTML = '';
    const cleared = Formulas.getClearedFloors(state);
    Object.values(GameConfig.prestige.challenges).forEach(ch => {
      const completed = Boolean(state.challenges.completed[ch.id]);
      const active = state.challenges.active === ch.id;
      const goalMet = active && state.level >= ch.targetLevel && cleared >= ch.targetAbyss;
      const card = document.createElement('div');
      card.className = 'target-card col';
      card.innerHTML = `
        <div class="row-between">
          <strong>${iconHTML(ch.iconKey, { size: 'sm', tone: 'crimson' })} ${escapeHtml(ch.name)} ${completed ? iconHTML('actions.check', { size: 'xs', tone: 'gold' }) : ''}</strong>
          <span class="accent small">${escapeHtml(ch.goalDesc)}</span>
        </div>
        <div class="warn-line">Restrição: ${escapeHtml(ch.restrictionDesc)}</div>
        <div class="pos small">Recompensa: ${escapeHtml(ch.rewardDesc)}</div>
        ${active ? `<div class="target-sub">Progresso: Nv ${state.level}/${ch.targetLevel} • Abismo ${cleared}/${ch.targetAbyss}</div>` : ''}
        <button class="btn btn-sm ${goalMet ? 'btn-primary' : ''}" ${active && !goalMet ? 'disabled' : ''}>
          ${goalMet ? `${iconHTML('combat.win', { size: 'xs', tone: 'gold' })} Concluir Desafio!` : (active ? 'Desafio em Andamento' : 'Iniciar Ciclo com este Desafio')}
        </button>`;
      card.querySelector('button').addEventListener('click', () => { goalMet ? this.cb.onCompleteChallenge() : this.cb.onStartChallenge(ch.id); });
      cl.appendChild(card);
    });
  },

  // ==========================================================================
  // MERCADO / BOLSA / FORJA
  // ==========================================================================
  renderMarketSection() {
    const state = StateManager.state;
    const sub = this.subtab.market;
    ['shop', 'inventory', 'forge'].forEach(s => $(`subtab-m-${s}`).classList.toggle('btn-primary', sub === s));
    $('btn-refresh-shop').style.display = sub === 'shop' ? 'inline-flex' : 'none';
    const list = $('market-list');
    list.innerHTML = '';

    const cap = WorldSystems.getBagCapacity();
    const tonic = WorldSystems.getEnergyPotionStatus(state);
    const tonicTxt = tonic.left === 0
      ? `Tônicos: saturado — renova em ${Math.ceil(tonic.resetsInSec / 60)} min`
      : `Tônicos: ${tonic.used}/${tonic.max} usados (próximo: ${Math.round(tonic.mult * 100)}% do efeito${tonic.used > 0 ? `, renova em ${Math.ceil(tonic.resetsInSec / 60)} min` : ''})`;
    const bagLine = `<div class="bag-line ${state.inventory.length >= cap ? 'full' : ''}">${iconHTML('subtabs.inventory', { size: 'xs' })} Bolsa: <strong>${state.inventory.length}/${cap}</strong> • ${iconHTML('items.tonic', { size: 'xs', tone: 'energy' })} ${tonicTxt}</div>`;

    if (sub === 'shop') {
      list.insertAdjacentHTML('beforeend', bagLine);
      const refresh = $('btn-refresh-shop');
      refresh.dataset.need = '1';
      refresh.dataset.needGold = '25';
      state.shopStock.forEach((item, idx) => {
        const el = document.createElement('div');
        el.className = 'item-card';
        if (item.type === 'consumable') {
          el.innerHTML = `
            <div class="grow"><strong>${iconHTML(itemIcon(item), { size: 'sm', tone: 'hp' })} ${escapeHtml(item.name)}</strong>
              <p class="target-sub">${escapeHtml(item.desc)}</p></div>
            <button class="btn btn-gold btn-sm" data-need data-need-gold="${item.price}">${fmt(item.price)} ${gold()}</button>`;
        } else {
          el.innerHTML = `
            <div class="grow"><strong class="rarity-${escapeHtml(item.rarity)}">${iconHTML(itemIcon(item), { size: 'sm' })} ${escapeHtml(item.name)} [${SLOT_NAMES[item.slot]}]</strong>
              <div class="target-sub">${this.formatStatsInline(WorldSystems.getItemEffectiveStats(item))}</div>
              ${this.formatItemComparisonHTML(item, state.equipment[item.slot])}</div>
            <button class="btn btn-gold btn-sm" data-need data-need-gold="${item.price}">${fmt(item.price)} ${gold()}</button>`;
        }
        el.querySelector('button').addEventListener('click', () => this.cb.onBuyItem(idx));
        list.appendChild(el);
      });

      const head = document.createElement('div');
      head.className = 'sell-head';
      head.innerHTML = '<span>Vender Itens da Bolsa</span><span class="small muted">50% do valor original</span>';
      list.appendChild(head);
      if (state.inventory.length === 0) list.insertAdjacentHTML('beforeend', '<p class="muted center">Nenhum item na bolsa para vender.</p>');
      state.inventory.forEach(item => {
        const el = document.createElement('div');
        el.className = 'item-card';
        const sellVal = WorldSystems.getItemSellValue(item);
        el.innerHTML = `
          <div class="grow"><strong class="${item.rarity ? `rarity-${escapeHtml(item.rarity)}` : ''}">${iconHTML(itemIcon(item), { size: 'sm' })} ${escapeHtml(item.name)}${item.upgradeLevel > 0 ? ` +${item.upgradeLevel}` : ''}</strong>
            <div class="target-sub">${item.type === 'consumable' ? escapeHtml(item.desc || 'Consumível') : this.formatStatsInline(WorldSystems.getItemEffectiveStats(item))}</div></div>
          <button class="btn btn-sm">Vender +${fmt(sellVal)} ${gold()}</button>`;
        el.querySelector('button').addEventListener('click', () => this.cb.onSellItem(item.uid));
        list.appendChild(el);
      });
    } else if (sub === 'inventory') {
      list.insertAdjacentHTML('beforeend', bagLine);
      if (state.inventory.length === 0) { list.insertAdjacentHTML('beforeend', '<p class="muted center">Inventário vazio.</p>'); return; }
      const bulk = document.createElement('div');
      bulk.className = 'btn-row bulk-row';
      bulk.innerHTML = `
        <button class="btn btn-sm" data-bulk="common">${iconHTML('actions.salvage', { size: 'xs' })} Sucatar Comuns</button>
        <button class="btn btn-sm" data-bulk="uncommon">${iconHTML('actions.salvage', { size: 'xs' })} Comuns + Incomuns</button>`;
      bulk.querySelectorAll('button').forEach(b => b.addEventListener('click', async () => {
        const ok = await this.confirm({
          title: 'Sucatar em massa?',
          html: '<p>Equipamentos dessas raridades viram Sucata Arcana. Itens que seriam <strong>melhores</strong> que o equipado são preservados; runas encaixadas voltam à bolsa de runas.</p>',
          okLabel: 'Sucatar', danger: true
        });
        if (ok) this.cb.onSalvageBulk(b.dataset.bulk);
      }));
      list.appendChild(bulk);

      state.inventory.forEach(item => {
        const el = document.createElement('div');
        el.className = 'item-card';
        const sellVal = WorldSystems.getItemSellValue(item);
        if (item.type === 'consumable') {
          el.innerHTML = `
            <div class="grow"><strong>${iconHTML(itemIcon(item), { size: 'sm', tone: 'hp' })} ${escapeHtml(item.name)}</strong>
              <p class="target-sub">${escapeHtml(item.desc)}</p></div>
            <div class="col-btns">
              <button class="btn btn-primary btn-sm" data-act="use">Usar</button>
              <button class="btn btn-sm" data-act="sell">Vender +${fmt(sellVal)} ${gold()}</button>
            </div>`;
          el.querySelector('[data-act="use"]').addEventListener('click', () => this.cb.onUseConsumable(item.uid));
        } else {
          const scrap = WorldSystems.getSalvageValue(item);
          el.innerHTML = `
            <div class="grow"><strong class="rarity-${escapeHtml(item.rarity)}">${iconHTML(itemIcon(item), { size: 'sm' })} ${escapeHtml(item.name)}${item.upgradeLevel > 0 ? ` +${item.upgradeLevel}` : ''} [${SLOT_NAMES[item.slot]}]</strong>
              <div class="target-sub">${this.formatStatsInline(WorldSystems.getItemEffectiveStats(item))}</div>
              ${this.formatItemComparisonHTML(item, state.equipment[item.slot])}</div>
            <div class="col-btns">
              <button class="btn btn-primary btn-sm" data-act="equip">Equipar</button>
              <button class="btn btn-sm" data-act="sell">Vender +${fmt(sellVal)} ${gold()}</button>
              <button class="btn btn-sm" data-act="salvage">${iconHTML('actions.salvage', { size: 'xs' })} +${scrap} ${iconHTML('currency.scrap', { size: 'xs', tone: 'amber' })}</button>
            </div>`;
          el.querySelector('[data-act="equip"]').addEventListener('click', () => this.cb.onEquipItem(item.uid));
          el.querySelector('[data-act="salvage"]').addEventListener('click', () => this.cb.onSalvageItem(item.uid));
        }
        el.querySelector('[data-act="sell"]').addEventListener('click', () => this.cb.onSellItem(item.uid));
        list.appendChild(el);
      });
    } else {
      this.renderForge(list);
    }
  },

  renderForge(list) {
    const state = StateManager.state;
    list.insertAdjacentHTML('beforeend', `
      <div class="forge-res">
        <span>${iconHTML('currency.scrap', { size: 'sm', tone: 'amber' })} Sucata: <strong>${fmt(state.materials.scrap)}</strong></span>
        <span>${iconHTML('currency.lunarShard', { size: 'sm', tone: 'soul' })} Frag. Lunares: <strong>${fmt(state.materials.lunarShards)}</strong></span>
      </div>`);

    ['weapon', 'armor', 'relic'].forEach(slot => {
      const item = state.equipment[slot];
      const card = document.createElement('div');
      card.className = 'target-card col';
      if (!item) {
        card.innerHTML = `<div class="muted">${SLOT_NAMES[slot]}: Nenhum item equipado</div>`;
        list.appendChild(card);
        return;
      }
      const upg = WorldSystems.getForgeUpgradeCost(item, state);
      const maxUpg = item.upgradeLevel >= GameConfig.curves.maxUpgradeLevel;
      const temperCost = WorldSystems.getTemperCost(item);
      const maxTemper = GameConfig.curves.temperCosts.length;
      const slots = WorldSystems.getItemRuneSlots(item, state);
      const runes = item.runes || [];
      const runeBtns = Array.from({ length: slots }).map((_, i) => {
        const id = runes[i];
        if (id) {
          const m = GameConfig.runeCatalog.find(r => r.id === id);
          return `<button class="btn btn-sm rune-on" data-rem="${i}">${iconHTML(m?.iconKey, { size: 'xs', tone: 'soul' })} ${escapeHtml(m?.name || id)} ✕</button>`;
        }
        return `<button class="btn btn-sm" data-add="1" ${state.runes.length === 0 ? 'disabled' : ''}>+ Encaixar Runa</button>`;
      }).join('');

      card.innerHTML = `
        <div class="row-between">
          <strong class="rarity-${escapeHtml(item.rarity)}">${iconHTML(itemIcon(item), { size: 'sm' })} ${escapeHtml(item.name)} (+${item.upgradeLevel || 0}${item.temper ? ` ☾${item.temper}` : ''})</strong>
          <button class="btn btn-gold btn-sm" data-upg="1" data-need ${maxUpg ? 'data-hard="1"' : ''} data-need-scrap="${upg.scrap}" data-need-gold="${upg.gold}">
            ${maxUpg ? 'MÁX' : `+1 (${upg.scrap}${iconHTML('currency.scrap', { size: 'xs', tone: 'amber' })} / ${fmt(upg.gold)}${gold()})`}
          </button>
        </div>
        <div class="target-sub">${this.formatStatsInline(WorldSystems.getItemEffectiveStats(item))}</div>
        <div class="row-between temper-row">
          <span class="small">Têmpera Lunar ${item.temper || 0}/${maxTemper} <span class="muted">(+${Math.round(GameConfig.curves.temperStatPerLevel * 100)}% por nível)</span></span>
          <button class="btn btn-sm btn-soul" data-temper="1" data-need ${temperCost === null ? 'data-hard="1"' : ''} ${temperCost !== null ? `data-need-shards="${temperCost}"` : ''}>
            ${temperCost === null ? 'MÁX' : `Temperar (${temperCost} ${iconHTML('currency.lunarShard', { size: 'xs', tone: 'soul' })})`}
          </button>
        </div>
        <div class="target-sub">Soquetes de Runa (${runes.length}/${slots})${slots === 0 ? ' — itens Comuns/Incomuns não aceitam runas' : ''}</div>
        <div class="rune-row">${runeBtns}</div>`;

      card.querySelector('[data-upg]').addEventListener('click', () => this.cb.onForgeUpgrade(slot));
      card.querySelector('[data-temper]').addEventListener('click', () => this.cb.onTemperItem(slot));
      card.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => this.pickRune(slot)));
      card.querySelectorAll('[data-rem]').forEach(b => b.addEventListener('click', () => this.cb.onUnsocketRune(slot, Number(b.dataset.rem))));
      list.appendChild(card);
    });

    const box = document.createElement('div');
    box.className = 'rune-box';
    box.innerHTML = `<div class="sell-head"><span>Runas na Bolsa (${state.runes.length})</span></div>` +
      (state.runes.length === 0
        ? '<div class="muted small">Envie esquadrões em Expedições para obter Runas.</div>'
        : state.runes.map(r => `<div class="rune-line">${iconHTML(r.iconKey || 'subtabs.abyss', { size: 'xs', tone: 'soul' })} <strong>${escapeHtml(r.name)}</strong>: ${escapeHtml(r.desc)}</div>`).join(''));
    list.appendChild(box);
  },

  async pickRune(slot) {
    const state = StateManager.state;
    if (state.runes.length === 0) return;
    const buttons = state.runes.map(r => ({ label: `${r.name} — ${r.desc}`, value: r.uid }));
    buttons.push({ label: 'Cancelar', value: null });
    const uid = await this.dialog({ title: 'Escolha a runa', html: '<p>Qual runa deseja encaixar?</p>', buttons, dismissValue: null });
    if (uid) this.cb.onSocketRune(slot, uid);
  },

  formatItemComparisonHTML(candidate, equipped) {
    if (!candidate || candidate.type === 'consumable') return '';
    const cmp = WorldSystems.compareItemWithEquipped(candidate, equipped);
    if (!cmp.hasEquipped) {
      return `<div class="cmp">vs ${SLOT_NAMES[candidate.slot]} vazio: <strong class="pos">Ganho total (+${fmt(cmp.totalScoreDelta)})</strong></div>`;
    }
    const parts = Object.entries(cmp.deltas).filter(([, d]) => d !== 0).map(([k, d]) =>
      `<span class="${d > 0 ? 'pos' : 'neg'} b">${d > 0 ? '+' : ''}${fmt(d)} ${STAT_SHORT[k]}</span>`);
    const verdict = cmp.totalScoreDelta > 0 ? `<span class="pos">Compensa trocar (+${fmt(cmp.totalScoreDelta)})</span>`
      : (cmp.totalScoreDelta < 0 ? `<span class="neg">Perda geral (${fmt(cmp.totalScoreDelta)})</span>` : '<span class="muted">Equivalente (=)</span>');
    return `<div class="cmp">vs <em>${escapeHtml(equipped.name)}</em>: ${parts.length ? parts.join(' • ') : '<span class="muted">Sem mudança</span>'} — ${verdict}</div>`;
  },

  formatStatsInline(stats) {
    return Object.entries(stats || {}).filter(([, v]) => v > 0).map(([k, v]) => `+${fmt(v)} ${STAT_SHORT[k]}`).join(' • ');
  },

  // ==========================================================================
  // PERFIL: ESTATÍSTICAS, CONQUISTAS, NUVEM
  // ==========================================================================
  renderSettingsSection() {
    this._applySubtabs('settings');
    const state = StateManager.state;
    if (this.subtab.settings === 'backup') { this.updateCloudCard(); return; }

    const lt = state.lifetime;
    const mult = Formulas.getAchievementMultiplier(lt);
    const title = Narrative.getTitle(lt);
    $('lifetime-stats-grid').innerHTML = `
      ${title ? `<div class="span2 title-line">Título: <strong>${escapeHtml(title)}</strong></div>` : ''}
      <div>Abates Totais: <strong>${fmt(lt.totalKills)}</strong></div>
      <div>Ouro Vitalício: <strong>${fmt(lt.totalGoldEarned)}</strong></div>
      <div>Maior Abismo: <strong>Andar ${Formulas.getClearedFloors(state) > 0 ? Formulas.getClearedFloors(state) : 0}</strong></div>
      <div>Expedições: <strong>${lt.expeditionsCompleted}</strong></div>
      <div>Críticos Totais: <strong>${fmt(lt.critsLanded)}</strong></div>
      <div>Bônus Conquistas: <strong class="pos">+${((mult - 1) * 100).toFixed(0)}%</strong></div>`;

    $('achievements-list').innerHTML = GameConfig.achievements.map(ach => {
      const val = lt[ach.statKey] || 0;
      const tier = ach.tiers.filter(t => val >= t).length;
      const next = ach.tiers[tier] || ach.tiers[ach.tiers.length - 1];
      const t = Narrative.getAchievementTitle(ach.id, tier);
      return `
        <div class="ach-row">
          <span>${iconHTML(ach.iconKey, { size: 'xs', tone: tier > 0 ? 'gold' : 'muted', active: tier > 0 })} <strong>${escapeHtml(ach.name)}</strong> (Tier ${tier}/${ach.tiers.length})${t ? ` <em class="muted">«${escapeHtml(t)}»</em>` : ''}</span>
          <span class="muted">${fmt(val)} / ${fmt(next)}</span>
        </div>`;
    }).join('');
  },

  updateCloudCard() {
    const badge = $('ui-cloud-status');
    const out = $('cloud-auth-logged-out'), inn = $('cloud-auth-logged-in');
    const note = $('ui-cloud-note'), resume = $('btn-cloud-resume');
    if (!badge) return;
    const set = (txt, color) => { badge.textContent = txt; badge.style.color = color; };
    const status = CloudSync.status;
    const user = CloudSync.user;

    if (!CloudSync.isAvailable() || status === 'unavailable') {
      set('Indisponível (modo offline)', 'var(--text-muted)');
      out.style.display = 'none'; inn.style.display = 'none';
      if (note) note.textContent = 'Não foi possível carregar o serviço de nuvem agora. O jogo segue normalmente e salva no aparelho; tente recarregar com internet.';
      if (resume) resume.style.display = 'none';
      return;
    }
    if (status === 'loading' || status === 'idle') {
      set('Conectando…', 'var(--text-secondary)');
      out.style.display = user ? 'none' : 'block'; inn.style.display = user ? 'block' : 'none';
      return;
    }
    if (user) {
      const paused = StateManager.cloudPaused;
      const err = StateManager.cloudError;
      set(paused ? 'Pausado' : (err ? 'Erro de envio' : 'Conectado'), paused ? 'var(--accent-secondary)' : (err ? 'var(--danger)' : 'var(--success)'));
      out.style.display = 'none'; inn.style.display = 'block';
      $('ui-cloud-user-email').textContent = user.email || 'Jogador';
      $('ui-cloud-last-sync').textContent = StateManager.lastCloudSyncAt
        ? new Date(StateManager.lastCloudSyncAt).toLocaleString('pt-BR') : 'Ainda não sincronizado nesta sessão';
      if (note) note.textContent = paused
        ? 'Sincronização automática pausada: existe um conflito entre este aparelho e a nuvem. Nada foi sobrescrito.'
        : (err ? `Último envio falhou (${err}). Tentaremos de novo.` : (StateManager.cloudDirty ? 'Alterações aguardando envio…' : 'Tudo sincronizado.'));
      if (resume) resume.style.display = paused ? 'block' : 'none';
    } else {
      set('Desconectado', 'var(--accent-secondary)');
      out.style.display = 'block'; inn.style.display = 'none';
      if (note) note.textContent = 'Entre para guardar o herói na nuvem e jogar em outros aparelhos.';
      if (resume) resume.style.display = 'none';
    }
  },

  // ==========================================================================
  // COMBATE ANIMADO
  // ==========================================================================
  isCombatBusy() { return Boolean(this._combat); },

  renderCombatLog(entries) {
    const box = $('combat-log');
    box.innerHTML = entries.map(l => `<div class="log-entry">${l}</div>`).join('');
    box.scrollTop = box.scrollHeight;
  },

  showCombatFrames(frames) {
    const hud = $('combat-hud');
    hud?.classList.add('hidden');
    this.renderCombatLog(frames.map(f => f.html));
  },

  _setHud(meta, pHp, eHp) {
    const pct = (v, m) => `${Math.max(0, Math.min(100, (v / Math.max(1, m)) * 100))}%`;
    $('hud-p-fill').style.width = pct(pHp, meta.playerMaxHp);
    $('hud-e-fill').style.width = pct(eHp, meta.enemyMaxHp);
    $('hud-p-hp').textContent = `${fmt(Math.max(0, pHp))}/${fmt(meta.playerMaxHp)}`;
    $('hud-e-hp').textContent = `${fmt(Math.max(0, eHp))}/${fmt(meta.enemyMaxHp)}`;
  },

  presentBattle(res, meta, onDone) {
    const frames = res.frames || [];
    const animate = FX.settings.animateCombat && frames.length > 0;
    const hud = $('combat-hud');
    const logBox = $('combat-log');
    const skip = $('btn-skip-combat');
    $('hud-p-name').textContent = meta.playerName;
    $('hud-e-name').textContent = meta.enemyName;
    $('hud-e-name').classList.toggle('boss', Boolean(meta.isBoss));
    hud.classList.remove('hidden');
    logBox.innerHTML = '';
    hud.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    this._setHud(meta, meta.playerMaxHp, meta.enemyMaxHp);

    const finish = () => {
      if (!this._combat) return;
      clearTimeout(this._combat.timer);
      this._combat = null;
      skip.classList.add('hidden');
      const last = frames[frames.length - 1];
      if (last) this._setHud(meta, last.pHp ?? 0, last.eHp ?? 0);
      onDone?.();
    };

    this._combat = { timer: null, i: 0, frames, meta, finish };

    const addLine = (f) => {
      const d = document.createElement('div');
      d.className = `log-entry k-${f.kind}`;
      d.innerHTML = f.html;
      logBox.appendChild(d);
      logBox.scrollTop = logBox.scrollHeight;
    };
    const react = (f) => {
      const k = f.kind;
      if (k === 'hit' || k === 'skill') { this._flash('hud-e-box'); FX.play(k === 'skill' ? 'skill' : 'hit'); }
      else if (k === 'crit') { this._flash('hud-e-box', 'crit'); FX.play('crit'); FX.vibrate(25); }
      else if (k === 'e-hit') { this._flash('hud-p-box'); FX.play('hit'); FX.vibrate(18); }
      else if (k === 'e-crit') { this._flash('hud-p-box', 'crit'); FX.play('crit'); FX.vibrate(40); }
      else if (k === 'dodge-e' || k === 'dodge-p') FX.play('dodge');
      else if (k === 'bleed') FX.play('bleed');
      else if (k === 'heal' || k === 'leech') FX.play('heal');
      else if (k === 'boss') FX.play('boss');
    };

    if (!animate) {
      frames.forEach(addLine);
      finish();
      return;
    }

    skip.classList.remove('hidden');
    let lastP = meta.playerMaxHp, lastE = meta.enemyMaxHp;
    const step = () => {
      const c = this._combat;
      if (!c) return;
      if (c.i >= frames.length) { c.timer = setTimeout(finish, 450); return; }
      const f = frames[c.i++];
      if (typeof f.pHp === 'number') lastP = f.pHp;
      if (typeof f.eHp === 'number') lastE = f.eHp;
      addLine(f);
      this._setHud(meta, lastP, lastE);
      react(f);
      const slow = f.kind === 'boss' || f.kind === 'lore' || f.kind === 'win' || f.kind === 'lose';
      c.timer = setTimeout(step, slow ? 650 : (f.kind === 'info' ? 220 : 340));
    };
    step();
  },

  skipCombat() {
    const c = this._combat;
    if (!c) return;
    clearTimeout(c.timer);
    const logBox = $('combat-log');
    for (; c.i < c.frames.length; c.i++) {
      const f = c.frames[c.i];
      const d = document.createElement('div');
      d.className = `log-entry k-${f.kind}`;
      d.innerHTML = f.html;
      logBox.appendChild(d);
    }
    logBox.scrollTop = logBox.scrollHeight;
    c.finish();
  },

  _flash(id, cls = 'flash') {
    const el = $(id);
    if (!el) return;
    el.classList.remove('flash', 'crit');
    void el.offsetWidth;
    el.classList.add(cls);
  }
};
