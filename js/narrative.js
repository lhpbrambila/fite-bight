/**
 * ============================================================================
 * NARRATIVE.JS — TEXTOS, CRÔNICAS, FALAS DE CHEFES E TÍTULOS (IMERSÃO)
 * ============================================================================
 * Sem dependência de DOM. Toda função aceita um `rng` opcional (testes determinísticos).
 * Todo texto dinâmico passa por escapeHtml antes de entrar em HTML.
 */
import { GameConfig } from './config.js';
import { escapeHtml } from './utils.js';

const pick = (arr, rng = Math.random) => arr[Math.floor(rng() * arr.length)];

export const PROLOGUES = {
  vampire: {
    title: 'Clã Carmesim',
    paragraphs: [
      'A cidade dorme, mas os sinos da Catedral Submersa tocam só para você.',
      'O sangue que já foi seu agora pertence à noite — e a noite cobra juros.',
      'Há séculos o Clã sussurra seu nome pelos corredores de pedra. Hoje, pela primeira vez, você responde.'
    ]
  },
  werewolf: {
    title: 'Matilha da Lua Sangrenta',
    paragraphs: [
      'Uivos antigos descem a serra e encontram, em seu peito, uma voz que já sabia a resposta.',
      'A fera nunca esteve dentro de você: você é que sempre esteve dentro dela, esperando a lua.',
      'A Matilha não pergunta quem você foi. Pergunta apenas se vai correr com ela.'
    ]
  }
};

const BOSS_LINES = {
  'Lorde Malakor': {
    intro: ['Água negra escorre dos vitrais. "Mais um cordeiro para o altar afundado", ecoa Malakor.'],
    defeat: ['Malakor desmorona; a Catedral Submersa range e solta bolhas de sombra.']
  },
  'Fenris, Presa Abissal': {
    intro: ['Fenris ergue o focinho para a lua. "Cheiro de medo. Cheiro de jantar."'],
    defeat: ['A Presa Abissal tomba em silêncio. Ao longe, a matilha deixa de uivar.']
  },
  'Condessa Carmilla': {
    intro: ['Carmilla sorri sem mostrar os dentes. "Entre, querido. O véu já está posto para você."'],
    defeat: ['O sorriso de Carmilla se desfaz como renda velha; o véu cai com ela.']
  },
  'Azazel, o Arquivista': {
    intro: ['Azazel não levanta os olhos do livro. "Você consta aqui. Seu fim, também."'],
    defeat: ['Azazel fecha o grimório uma última vez. Seu nome, por fim, some das páginas.']
  }
};

const MECH_LINES = {
  obsidian_shell: ['A pele do guardião endurece em obsidiana; golpes certeiros resvalam sem efeito.'],
  soul_leech:     ['Fios de sombra ligam o guardião a você. Cada batida do seu coração o alimenta.'],
  dark_mirror:    ['Uma superfície negra ondula diante do guardião. Cada golpe seu vai voltar.']
};

const WIN_FLAVOR = [
  'A noite se cala por um instante.',
  'O silêncio depois do golpe final tem gosto de ferro.',
  'Você limpa a lâmina; o escuro agradece.',
  'Um corvo pousa perto do corpo e não pergunta nada.',
  'Algo nas sombras toma nota da sua vitória.'
];
const LOSE_FLAVOR = [
  'Você recua, sangrando, e jura que a próxima será diferente.',
  'A escuridão ri baixinho — mas guarda o seu nome para depois.',
  'Cada cicatriz é uma lição escrita com a sua própria tinta.',
  'Você sobrevive. Por hoje, isso basta.'
];
const LEVEL_UP = [
  'Algo antigo desperta em seu sangue.',
  'Os sinos distantes tocam um compasso a mais.',
  'A sombra que você projeta ficou ligeiramente mais longa.'
];

const MOON_LORE = {
  new_moon:    'Sem lua, o mundo esquece de vigiar — bom para quem caça sem ser visto.',
  waxing_moon: 'A lua cresce e o conhecimento corre mais rápido nas veias.',
  full_moon:   'Tudo o que é feral e tudo o que é faminto fica mais perigoso esta noite.',
  waning_moon: 'A lua mingua; metais e pedras ficam dóceis nas mãos dos ferreiros.'
};

const TITLES = {
  kills: ['Aprendiz da Foice', 'Ceifador', 'Pesadelo dos Vivos', 'Ceifador da Noite'],
  gold:  ['Coletor de Moedas', 'Agiota das Sombras', 'Magnata Sombrio', 'Soberano do Tesouro Negro'],
  abyss: ['Curioso do Abismo', 'Andarilho do Véu', 'Habitante das Profundezas', 'Filho do Abismo'],
  exped: ['Batedor de Cinzas', 'Mestre de Expedições', 'Cartógrafo das Trevas', 'Senhor das Rotas Proibidas'],
  arena: ['Duelista Noturno', 'Campeão de Becos', 'Terror do Ranking', 'Lenda Viva da Arena'],
  nemesis: ['Quem Não Esquece', 'Algoz de Rivais', 'Cobrador de Dívidas', 'Dono das Próprias Cicatrizes']
};

function fmtDuration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h <= 0) return `${m} min`;
  return m > 0 ? `${h} h ${m} min` : `${h} h`;
}

export const Narrative = {
  getPrologue(faction) {
    return PROLOGUES[faction] || PROLOGUES.vampire;
  },

  bossIntro(enemy, rng = Math.random) {
    const lines = [];
    const boss = BOSS_LINES[enemy?.name];
    if (boss) lines.push(pick(boss.intro, rng));
    if (enemy?.mechanic && MECH_LINES[enemy.mechanic.id]) lines.push(pick(MECH_LINES[enemy.mechanic.id], rng));
    return lines;
  },

  bossDefeat(enemy, rng = Math.random) {
    const boss = BOSS_LINES[enemy?.name];
    return boss ? pick(boss.defeat, rng) : null;
  },

  arenaIntro(enemy, faction, rng = Math.random) {
    const foe = faction === 'werewolf' ? 'sanguessuga' : 'vira-lata';
    return [pick([
      `A multidão murmura. ${enemy.name} entra na arena, e o ar fica pesado.`,
      `Um ${foe} de reputação aceita o desafio. Ninguém aposta barato.`,
      `${enemy.name} não diz nada. Apenas mostra os dentes sob a luz das tochas.`
    ], rng)];
  },
  arenaWin(enemy, rng = Math.random) {
    return pick([
      `${enemy.name} cai. O ranking vai ouvir o seu nome.`,
      'A arena ruge. Mais um nome riscado da parede dos temidos.',
      'Você limpa o sangue alheio e segue de cabeça erguida.'
    ], rng);
  },
  arenaLose(enemy, rng = Math.random) {
    return pick([
      `${enemy.name} vence. A multidão não perdoa fraquezas.`,
      'Você é arrastado para fora da arena. O orgulho dói mais que as feridas.',
      'Derrota. Volte quando a lua estiver do seu lado.'
    ], rng);
  },
  nemesisBorn(nem) {
    return `${nem.name} sobreviveu ao duelo e guardou o seu cheiro. Nasce um Nêmesis: <strong>${nem.name}, ${nem.epithet}</strong>.`;
  },
  nemesisGrew(nem) {
    return `${nem.name} ri baixo: cada vitória sobre você o torna maior. (Derrotas: ${nem.wins})`;
  },
  nemesisIntro(enemy, rng = Math.random) {
    return [pick([
      'Ele já esperava por você. Os passos ecoam como numa conversa interrompida.',
      'Uma velha cicatriz lateja. O rival sorri: "Voltou para terminar?"',
      'Não há pressa na voz dele. Só a memória do último encontro.'
    ], rng)];
  },
  nemesisSlain(nem, rng = Math.random) {
    return pick([
      `O fim de ${nem.name} é silencioso. A cicatriz, enfim, para de latejar.`,
      `${nem.name} cai de joelhos. "Eu... lembraria... de você", e se desfaz em cinzas.`,
      'A dívida está paga. O Abismo anota o nome do vencedor.'
    ], rng);
  },

  winFlavor(rng = Math.random) { return pick(WIN_FLAVOR, rng); },
  loseFlavor(rng = Math.random) { return pick(LOSE_FLAVOR, rng); },
  levelUpLine(level, rng = Math.random) { return `${pick(LEVEL_UP, rng)} (Nível ${level})`; },
  moonLore(moonId) { return MOON_LORE[moonId] || ''; },

  /** Título do jogador: o da conquista com mais tiers (desempate pela ordem da config). */
  getTitle(lifetime = {}) {
    let best = null;
    GameConfig.achievements.forEach(ach => {
      const val = lifetime[ach.statKey] || 0;
      const tier = ach.tiers.filter(t => val >= t).length;
      if (tier > 0 && (!best || tier > best.tier)) best = { id: ach.id, tier };
    });
    return best ? TITLES[best.id]?.[best.tier - 1] || '' : '';
  },

  getAchievementTitle(achId, tier) {
    return TITLES[achId]?.[tier - 1] || '';
  },

  /**
   * Crônica do retorno das sombras. Devolve HTML seguro e as recompensas a aplicar.
   * ctx: { state, offlineSec, passiveGold, workFinished, expeditionReady, moon, rival }
   */
  offlineChronicle(ctx, rng = Math.random) {
    const { state, offlineSec, passiveGold, workFinished, expeditionReady, moon, capped } = ctx;
    const lvl = Math.max(1, state.level || 1);
    const rival = escapeHtml(GameConfig.factions[state.faction]?.rivalName || 'Inimigo');
    const rewards = { gold: 0, scrap: 0, shards: 0 };
    const paragraphs = [];

    const span = fmtDuration(offlineSec);
    if (offlineSec < 3600) paragraphs.push(`Você se afastou por <strong>${span}</strong>. A Cripta mal teve tempo de esfriar.`);
    else if (offlineSec < 6 * 3600) paragraphs.push(`Você ficou ausente por <strong>${span}</strong>. As velas da Cripta queimaram até o toco.`);
    else if (offlineSec < 24 * 3600) paragraphs.push(`Longas horas — <strong>${span}</strong> — se arrastaram sem você. A poeira cobriu o seu trono.`);
    else paragraphs.push(`Um dia inteiro (ou mais) se foi. A Cripta guardou apenas o que <strong>${span}</strong> permite guardar.`);

    if (capped) {
      paragraphs.push('<em>A Cripta só acumula até 24 h de ausência; o restante do tempo se perdeu nas sombras.</em>');
    }
    if (passiveGold > 0) {
      paragraphs.push(`A renda da Cripta rendeu <strong>+${passiveGold.toLocaleString('pt-BR')} Ouro</strong>.`);
    }
    if (moon) {
      paragraphs.push(`<em>${escapeHtml(moon.name)}</em> — ${escapeHtml(this.moonLore(moon.id))}`);
    }
    if (workFinished) paragraphs.push('Seu turno de vigília <strong>terminou</strong>; o fruto do trabalho espera ser coletado.');
    if (expeditionReady) paragraphs.push('O esquadrão <strong>retornou</strong> das trevas e aguarda o seu relatório.');

    const hours = offlineSec / 3600;
    let eventCount = 0;
    if (offlineSec >= 600) eventCount = hours >= 8 ? 2 : (hours >= 1 ? 1 : (rng() < 0.5 ? 1 : 0));

    const pool = [
      () => {
        const gold = Math.floor(25 * lvl + Math.min(passiveGold * 0.1, 50 * lvl));
        rewards.gold += gold;
        return `Um mercador de rosto coberto deixou uma bolsa às portas da Cripta e partiu sem pedir nada. <strong>+${gold.toLocaleString('pt-BR')} Ouro</strong>.`;
      },
      () => {
        const scrap = 3 + Math.floor(lvl / 2);
        rewards.scrap += scrap;
        return `Saqueadores tentaram invadir o esconderijo. As sombras os repeliram e deixaram para trás ferro velho: <strong>+${scrap} Sucata Arcana</strong>.`;
      },
      () => {
        const shards = 1 + Math.floor(hours / 4);
        rewards.shards += shards;
        return `Sussurros vindos da lua riscaram o chão com pó brilhante: <strong>+${shards} Fragmento${shards > 1 ? 's' : ''} Lunar${shards > 1 ? 'es' : ''}</strong>.`;
      },
      () => {
        const scrap = 2 + Math.floor(lvl / 3);
        rewards.scrap += scrap;
        return `Um ${rival} rondou os muros durante a noite, farejou e foi embora, deixando uma armadilha desarmada: <strong>+${scrap} Sucata Arcana</strong>.`;
      },
      () => 'Um corvo pousou na janela, olhou para dentro e voou. Ninguém soube dizer se era presságio ou apenas um corvo.'
    ];

    // Embaralhamento de Fisher-Yates parcial: termina sempre, mesmo com rng degenerado.
    const order = pool.map((_, i) => i);
    const take = Math.min(eventCount, pool.length);
    for (let i = 0; i < take; i++) {
      const j = i + Math.floor(rng() * (order.length - i));
      [order[i], order[j]] = [order[j], order[i]];
      paragraphs.push(pool[order[i]]());
    }

    return {
      html: paragraphs.map(p => `<p class="chronicle-line">${p}</p>`).join(''),
      rewards
    };
  }
};
