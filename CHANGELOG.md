# Noctis Dominion — V5 (correções, balanceamento e imersão)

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
