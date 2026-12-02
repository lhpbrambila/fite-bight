/**
 * ============================================================================
 * SUPABASE.JS — NUVEM OPCIONAL E RESILIENTE (login + sync de save)
 * ============================================================================
 * O cliente é carregado por import() dinâmico: se a CDN estiver inacessível
 * (sem internet), o jogo continua 100% offline — a nuvem apenas fica "indisponível"
 * e tenta de novo no próximo login/ação. Credenciais e tabela (player_saves) inalteradas.
 */
const SUPABASE_URL = 'https://rhezfmxutnmdnpkrqtxl.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_MLPCoXOA3s0Ib4ouXc-NCQ_UMtKyyEF';
const SUPABASE_ESM = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
const LOAD_TIMEOUT_MS = 8000;

const isConfigured =
  SUPABASE_URL.startsWith('https://') &&
  !SUPABASE_URL.includes('SUA_SUPABASE_URL') &&
  Boolean(SUPABASE_ANON_KEY) &&
  SUPABASE_ANON_KEY !== 'SUA_SUPABASE_ANON_KEY';

/** Cliente do Supabase (null até o import terminar com sucesso). */
export let supabase = null;
let loadPromise = null;

async function loadClient() {
  if (supabase) return supabase;
  if (!isConfigured) return null;
  if (!loadPromise) {
    CloudSync.status = 'loading';
    loadPromise = (async () => {
      try {
        const mod = await Promise.race([
          import(/* @vite-ignore */ SUPABASE_ESM),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT_MS))
        ]);
        supabase = mod.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
        });
        CloudSync.status = 'ready';
      } catch (e) {
        console.warn('[Nuvem] Cliente Supabase indisponível (jogo segue offline):', e?.message || e);
        supabase = null;
        CloudSync.status = 'unavailable';
      }
      loadPromise = null; // permite nova tentativa depois
      return supabase;
    })();
  }
  return loadPromise;
}

const OFFLINE_MSG = 'Nuvem indisponível agora (sem conexão?). O jogo continua funcionando offline.';

export const CloudSync = {
  user: null,
  /** 'idle' | 'loading' | 'ready' | 'unavailable' */
  status: 'idle',
  _listening: false,

  /** O Supabase está configurado neste projeto? (a UI mostra o login mesmo antes do cliente carregar) */
  isAvailable() {
    return isConfigured;
  },

  isReady() {
    return Boolean(supabase);
  },

  async ensureClient() {
    const client = await loadClient();
    if (!client) throw new Error(OFFLINE_MSG);
    return client;
  },

  /** Seguro para chamar sem await: nunca lança. Retorna o usuário atual (ou null). */
  async init(onAuthChange) {
    try {
      const client = await loadClient();
      if (!client) return null;
      const { data } = await client.auth.getSession();
      this.user = data?.session?.user || null;

      if (!this._listening) {
        this._listening = true;
        client.auth.onAuthStateChange((event, session) => {
          this.user = session?.user || null;
          // Não chamar funções do Supabase aqui dentro (risco de deadlock): quem recebe deve adiar.
          if (onAuthChange) onAuthChange(this.user, event);
        });
      }
      return this.user;
    } catch (e) {
      console.warn('[Nuvem] init falhou:', e?.message || e);
      return null;
    }
  },

  async signUp(email, password) {
    const client = await this.ensureClient();
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) throw error;
    return data;
  },

  async signIn(email, password) {
    const client = await this.ensureClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    this.user = data.user;
    return data;
  },

  async signOut() {
    if (!supabase) { this.user = null; return; }
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    this.user = null;
  },

  async pushSave(stateObj) {
    if (!supabase || !this.user || !stateObj?.created) return null;

    // Mesmas colunas da tabela player_saves — nada novo é enviado.
    const payload = {
      user_id: this.user.id,
      character_name: stateObj.name || 'Iniciado',
      faction: stateObj.faction || 'vampire',
      level: Number(stateObj.level) || 1,
      max_abyss_floor: Number(stateObj.abyss?.maxFloor) || 1,
      prestige_count: Number(stateObj.prestige?.count) || 0,
      save_data: stateObj
    };

    const { data, error } = await supabase
      .from('player_saves')
      .upsert(payload, { onConflict: 'user_id' })
      .select('updated_at')
      .single();

    if (error) throw error;
    return data?.updated_at || new Date().toISOString();
  },

  async pullSave() {
    if (!supabase || !this.user) return null;

    const { data, error } = await supabase
      .from('player_saves')
      .select('save_data, updated_at')
      .eq('user_id', this.user.id)
      .maybeSingle();

    if (error) throw error;
    return data || null;
  },

  /**
   * Metadados leves do registro na nuvem ({updatedAt, deviceId}) ou null se não existir.
   * Tenta um select por caminho JSON (barato); se não suportado, cai para o pull completo.
   */
  async pullMeta() {
    if (!supabase || !this.user) return null;
    try {
      const { data, error } = await supabase
        .from('player_saves')
        .select('upd:save_data->>updatedAt, dev:save_data->>lastDeviceId')
        .eq('user_id', this.user.id)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return { updatedAt: Number(data.upd) || 0, deviceId: data.dev || null };
    } catch (e) {
      const full = await this.pullSave();
      if (!full) return null;
      return { updatedAt: Number(full.save_data?.updatedAt) || 0, deviceId: full.save_data?.lastDeviceId || null };
    }
  },

  /** Apaga o save da conta atual (requer policy de DELETE — veja supabase/setup.sql). */
  async deleteSave() {
    if (!supabase || !this.user) return false;
    const { error } = await supabase.from('player_saves').delete().eq('user_id', this.user.id);
    if (error) throw error;
    return true;
  }
};
