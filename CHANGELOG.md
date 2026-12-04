# Changelog

## V5.3 — Arena Noturna
- **Nova aba Combate → Arena**: ranking de um servidor fictício (40 rivais determinísticos). **Vampiros enfrentam lobisomens e vice-versa.**
- **Glória** estilo Elo (começa em 1000). Dificuldade indicada por rival (Fácil / Equilibrado / Difícil / Mortal).
- **Limite diário**: 5 ataques/dia (+1 na lua favorável à sua linhagem). Exige nível 5 e HP ≥ 40%.
- **Fases da lua**: lua da sua linhagem (Glória +30%, perdas −30%), lua hostil (−20% / perdas +30%), crescente (+10%), minguante (perdas −15%).
- **Invasões**: rivais podem atacar você, no máximo 2/dia, com escudo de 4h após uma derrota; saque limitado (≤2% do ouro e nível×40). Defesas vencidas dão ouro.
- **Temporadas semanais** (segunda 00:00): Glória comprimida 50% rumo a 1000 e recompensas por posição (mín. 3 ataques).
- A Arena persiste através do Despertar. Conquista nova: **Gladiador da Noite**.
- Corrigido o nome da fase duplicado na linha da lua. SW cache v8. 72 testes passando.

# Noctis Dominion — V5.2
- **Novos Alvos** agora realmente muda a lista: 12 inimigos (4 por faixa de dificuldade), nível e atributos com variação, e **afixos** (Blindado, Frenético, Espectral, Titânico) que alteram o perfil do inimigo e dão escolha tática. O sorteio evita repetir os nomes da rodada anterior e há aviso + animação.
- **Expedições**: o tempo escolhido (2/8/24 h) fica destacado no botão, o resumo mostra "Duração selecionada", o horário estimado de retorno (e a duração real com o bônus do esquadrão), e o botão de envio informa a duração.
- **Energia comprada deixou de ser atalho para subir de nível**: o Tônico da Lua Negra agora tem saturação (efeito 100% → 70% → 40%; máximo de 3 usos a cada 8 h, janela a partir do 1º uso), preço que cresce com o nível (+6%/nível), limite de 4 tônicos na Bolsa e não é consumido com energia cheia. A aba Loja/Bolsa mostra o estado da saturação.
- 59 testes automáticos.

# Noctis Dominion — V5.1

## Novidades da V5.1
- **Mini-chefe do andar 20 corrigido**: o Guardião tinha ~2× o poder de um andar normal e a *Sanguessuga Abissal* drenava 8% do seu HP por turno curando o chefe por inteiro (parede de ~0% de vitória). Agora: chefes de Abismo têm +10% de atributos (antes +55%) e a Sanguessuga drena 2,5% do HP máximo e cura só um terço ao chefe. Simulação (build base, sem Forja/Prestígio): andar 20 ≈ 48% de vitória (antes 0%); andares vizinhos seguem entre 80% e 99%.
- **Nêmesis**: ao perder uma caçada comum (nível ≥ 3) pode nascer (35%) um rival moldado no inimigo que o derrotou. Cada derrota para ele o fortalece (até 8) e ele escala com seu nível. Vencê-lo rende ouro triplo, Sucata, Fragmentos Lunares e equipamento Raro/Épico, além da conquista *Algoz de Nêmesis* (com títulos). Custa 30 de energia, aparece na aba Combate e some no Despertar.
- **Hall dos Imortais** (Despertar → Hall): cada Despertar grava a lenda da vida encerrada (ciclo, nível, andares, chefes, tempo de vida, essências, título, desafio) e mostra recordes. Guarda as últimas 30 vidas; vai junto com o save e a nuvem.
- Save sanitiza os novos campos; saves antigos ganham valores padrão. 54 testes automáticos.

# V5 — correções, balanceamento e imersão

Vínculo com o Supabase **preservado** (mesma URL/chave, mesma tabela `player_saves`, mesmo payload). Saves antigos (v4) migram automaticamente para v5.

## Bugs críticos corrigidos
- **Lobisomem quase injogável**: bônus de facção truncava (floor) e a mitigação de armadura anulava dano baixo → agora arredonda e usa mitigação proporcional (`dano²/(dano+armadura·0,75)`). Ambas as facções ficam equilibradas no início.
- **Combate**: Frenesi agora vale para habilidades e não é relançado enquanto ativo; vitória = inimigo morto e jogador vivo; no limite de turnos vence quem tem maior % de HP (recompensa ×0,6); Espelho Sombrio só reflete se o inimigo sobrevive; habilidades ignoram 30% da armadura e podem crítico.
- **Abismo**: `andar` (selecionado) separado de `limite` (fronteira). Só vencer a fronteira avança; andares antigos servem de farm. Desafios e prestígio usam andares **superados**.
- **Expedições**: duração nominal × real (bônus do Batedor agora real), risco de ferimentos quando o poder é menor que o exigido, nomes únicos.
- **Itens**: fonte única de atributos (Forja 8%/nível + Têmpera Lunar), compra/venda/sucata/equipar por `uid` (não por índice), Bolsa com limite de 60 (excedente de equipamento vira sucata), runas devolvidas ao vender/sucatar.
- **Tempo**: trabalho contínuo limitado a 24 h; relógio do aparelho voltando é tolerado; aba suspensa (>90 s) vira progresso offline com crônica.
- **Segurança de save**: importação/nuvem passam por lista branca (nomes sem `<>`, itens reconstruídos, números limitados). Nomes/itens/seguidores sempre escapados na tela (XSS).
- **Runas soltas e Fragmentos Lunares** agora persistem no Despertar (antes se perdiam; Fragmentos não tinham uso — agora servem à Têmpera Lunar).
- Poção de cura bloqueada no desafio *Maldição da Sede*; meta de desafio revalidada no clique.

## Sincronização na nuvem (sem sobrescrita silenciosa)
- Nunca mais "último a gravar vence": detecção de conflito por conta/aparelho; se divergir, o jogo **pergunta** (nuvem × aparelho, com resumo dos dois heróis).
- Auto-sync limitado a 1 envio/60 s, com verificação antes de enviar; pausa segura em conflito; botão para retomar.
- Jogo abre **sem esperar** a nuvem (carregamento dinâmico com timeout 8 s) e funciona 100% offline.
- Login direto na tela inicial (aparelho novo) e reset com escolha "só aparelho" ou "aparelho + nuvem".

## Imersão
- Prólogo por facção (máquina de escrever), falas de chefes, crônica do retorno com eventos, títulos por conquistas, lore das fases da lua e contagem regressiva (fases de 6 h).
- Combate animado com barras de vida, tremor/flash, botão **Pular**; efeitos sonoros sintetizados (sem arquivos), vibração e ambiente sombrio opcionais (Perfil → Efeitos).
- Zonas do Abismo a cada 10 andares com navegação de andares.
- Interface: só a aba ativa é redesenhada; tick de 1 s leve; diálogos próprios no lugar de `confirm()`; fila de avisos; suporte a notch/safe-area e *reduced motion*.

## PWA
- Service worker v5 (stale-while-revalidate, cache do CDN, nunca intercepta `supabase.co`), ícones PNG/SVG reais, manifest com `id`/`scope`.

## Testes
- 43 testes automáticos (Perfil → Save & Testes, ou `node js/tests.js`) + simulação de 120 h por facção.

## Instalação
1. Rode `supabase/setup.sql` no SQL Editor do Supabase (idempotente, não apaga dados).
2. Publique a pasta em HTTPS (ou `python3 -m http.server`).
