# RollHaven (antes "FATE Roller") — Auditoria técnica e plano

> O projeto foi renomeado para **RollHaven** em 2026-11-29 (seção 26). As seções anteriores mantêm o nome antigo como registro histórico.

Data: 2026-11-28

## 1. Auditoria do projeto

- A pasta do projeto estava **vazia**: não há código para preservar e nem repositório git.
- Ambiente: Node 22, npm 10.

## 2. O que foi verificado (fontes reais, não memória)

| Item | Fonte | Resultado |
|---|---|---|
| API do SDK | tipos do pacote `@owlbear-rodeo/sdk@3.1.0` (npm) | Confirmado (detalhes abaixo) |
| Manifesto | `owlbear-rodeo/dice` e `owlbear-rodeo/sdk-tutorials` (GitHub oficial) | Confirmado |
| Padrão de sincronização de rolagens | `owlbear-rodeo/dice` `src/plugin/DiceRollSync.tsx` | Usa `OBR.player.setMetadata` |
| docs.owlbear.rodeo | — | **Bloqueia acesso automatizado (HTTP 403).** Os limites numéricos abaixo marcados como "não verificado" precisam ser confirmados no navegador. |

### APIs do SDK que vamos usar (todas existem na v3.1.0)

- `OBR.onReady(cb)`, `OBR.isAvailable` (false fora do Owlbear → permite rodar a UI em modo local para desenvolvimento).
- `OBR.broadcast.sendMessage(channel, data, { destination: "REMOTE" | "LOCAL" | "ALL" })` e `OBR.broadcast.onMessage(channel, ({ data, connectionId }) => …)`.
- `OBR.player.getName() / getRole(): "GM" | "PLAYER" / getId() / getConnectionId() / getColor() / getMetadata() / setMetadata() / onChange()`.
- `OBR.party.getPlayers() / onChange(players => …)` — cada `Player` traz `id, connectionId, role, name, color, metadata`.
- `OBR.room.getMetadata() / setMetadata() / onMetadataChange()`.
- `OBR.notification.show(message, variant)`.
- `OBR.theme` (tema claro/escuro do Owlbear).

### Limitações reais da plataforma

1. **Não existe API de chat.** O SDK não tem nenhum método para escrever no chat nativo. → O histórico da sala será da própria extensão.
2. **Broadcast não é persistido.** Quem entra depois, ou recarrega a página, não recebe mensagens antigas.
3. **O popover é um iframe que é destruído ao fechar.** Com o popover fechado, ele não recebe broadcasts. A extensão Dice oficial resolve isso com `background_url` (página de fundo sempre carregada).
4. **Metadados têm limite de tamanho** (não verificado — algo na ordem de 16 kB por sala). Não serve para histórico nem para fichas.
5. **Armazenamento local fica no navegador de cada pessoa**, particionado pelo site do Owlbear. Trocar de navegador/computador = ficha não está lá → por isso o export/import JSON.
6. **Desenvolvimento local:** o Owlbear (HTTPS) carrega o iframe de `http://localhost`. O Vite ≥ 6 só libera CORS para origens localhost por padrão, então o `vite.config` precisa liberar `https://www.owlbear.rodeo` explicitamente.

## 3. A ficha de exemplo (PDF real de teste, nunca versionado)

Lida com `pdfjs-dist@4` (`getFieldObjects()`), a mesma biblioteca que a extensão usará no navegador. 1 página, 36 campos de texto, nenhum checkbox.

| Campo PDF | Significado |
|---|---|
| `Nome` | Nome do personagem |
| `Descrição` | Descrição |
| `Aspecto Principal` | Conceito |
| `Dificuldades` | Dificuldade (Trouble) |
| `Aspecto 3`, `Aspecto 4`, `Aspecto 5` | Outros aspectos |
| `Façanhas` | Façanhas (texto livre) |
| `Extras` | Extras |
| `Excepcional1..5`, `Ótimo1..5`, `Bom1..5`, `Razoável1..5`, `Regular1..5` | Perícias. **O nível vem do nome do campo**, o valor é a perícia |

Resultado da leitura bate exatamente com o esperado: as 10 perícias e os níveis da ficha foram reconhecidos.

Não há campos de estresse, consequências ou recarga neste modelo → serão campos opcionais editáveis à mão.

**Projeto da importação:** um "perfil de ficha" é uma tabela declarativa `regex do nome do campo → (dado, nível)`. O primeiro perfil é este modelo. Novos modelos = novo perfil, sem mudar o parser. Se nenhum perfil reconhecer o PDF, o usuário cai no editor manual (com os campos encontrados listados).

## 4. Decisões técnicas

| # | Decisão | Por quê |
|---|---|---|
| D1 | Vite + TypeScript estrito | Padrão das extensões oficiais |
| D2 | **Preact** para a UI | ~4 kB; a UI tem lista, formulários e editor — sem framework viraria código de DOM manual difícil de manter |
| D3 | `pdfjs-dist` carregado sob demanda (só ao importar); build legacy (veja D11) | Lê campos de formulário de verdade; não pesa no carregamento |
| D4 | IndexedDB direto (wrapper próprio pequeno) para fichas e histórico | Requisito; sem dependência extra |
| D5 | Vitest + `fake-indexeddb` para testes | Testes determinísticos de lógica e persistência |
| D6 | Dados: `crypto.getRandomValues` com amostragem por rejeição (byte < 255 → `% 3 − 1`) | Distribuição exatamente uniforme; gerador injetável nos testes |
| D7 | Sincronização (Fase 4): **broadcast** para tempo real + **página de fundo** (`background_url`) grava cada rolagem recebida no IndexedDB local + **metadado do jogador** com a última rolagem (como a Dice oficial) para quem entra depois | Contorna as limitações 2 e 3 sem backend |
| D8 | Payload compartilhado = só `{id, jogador, personagem, perícia, nível, dados, modificador, total, dificuldade?, resultado, hora}` | Nunca a ficha |
| D9 | Regra de resultado (Fase 3): diferença < 0 falha; 0 empate; 1–2 sucesso; ≥ 3 sucesso com estilo | Fate Básico/Core, **conferida no Fate Core SRD** em 2026-11-28 (seção 11). A escada de adjetivos (Terrível −2 … Lendário +8) é usada para a dificuldade |

## 5. Plano da Fase 1 — Fundação

Objetivo: a extensão abre dentro do Owlbear, identifica o jogador e mostra o esqueleto da interface. Nada de PDF ou rolagem ainda.

1. `git init`, `package.json`, Vite + TS estrito + Preact, Vitest.
2. `public/manifest.json` (`action` com popover, `background_url`), ícone SVG.
3. `vite.config.ts`: entradas `index.html` (popover) e `background.html`; CORS para `https://www.owlbear.rodeo`.
4. `src/obr.ts`: inicialização (`OBR.onReady`), leitura de nome/papel/cor do jogador, e modo local quando `OBR.isAvailable` é falso.
5. Esqueleto da UI com tema escuro: Personagem / Realizar teste / Resultado / Rolagens da sala (áreas vazias), cabendo no popover sem trocar de tela.
6. `background.ts` mínimo: só registra que carregou (prova que a página de fundo roda e compartilha o IndexedDB com o popover).
7. Teste de fumaça (Vitest) + `npm run build` sem erros.

### Validação da Fase 1 (precisa de você)

Eu não consigo entrar na sua conta do Owlbear. Quando eu terminar a Fase 1:

1. `npm run dev` (eu deixo rodando).
2. No Owlbear: perfil → Extensions → **Add Custom Extension** → `http://localhost:5173/manifest.json`.
3. Ativar a extensão numa sala; abrir o botão de ação → deve mostrar seu nome e papel (GM/Jogador).
4. Abrir a mesma sala em uma janela anônima como jogador → deve mostrar papel "PLAYER".

Critério de aceite: os 4 passos funcionam e o console do navegador não tem erros da extensão.

## 6. Integração com a Witchdice (investigado em 2026-11-28)

Fontes: catálogo oficial `owlbear-rodeo/extensions` → `https://witchdice.com/owlbear_ext/store.md` e `manifest.json`; código em `github.com/wickworks/witchdice` (último commit 2026-09-25, v2.0.1).

| Pergunta | Resposta |
|---|---|
| Código-fonte público? | Sim, `wickworks/witchdice`. |
| Licença | **GPL-3.0.** Copiar código dela obrigaria o FATE Roller a ser GPL-3.0 também. Não vamos copiar nada; só lemos para entender. |
| Documentação de integração | Nenhuma. O store.md descreve só recursos para o usuário. |
| API pública ou canal entre extensões? | **Não.** O código não tem `OBR.broadcast.onMessage`, nem `postMessage`, nem leitura de metadados de outras extensões como pedido de rolagem. |
| Dá para pedir uma rolagem e receber o resultado? | **Não.** As rolagens ficam no banco Firebase do witchdice.com. O Owlbear só guarda o nome da sala Witchdice (`com.witchdice.obr-extension/metadata` → `party_room`) nos metadados da sala. Escrever ou ler direto nesse Firebase seria mexer na parte interna de outro serviço — **descartado**. |
| Ela rola dados FATE (4dF)? | Não encontrei suporte a dados FATE no código do rolador. Ela oferece rolagem genérica (`XdY + N`). |
| O que ela envia para fora | Notificações do Owlbear (`OBR.notification.show`) e, opcionalmente, mensagens para o chat da extensão **Rumble!** (Battle-System). |

**Canal documentado encontrado (não é da Witchdice):** a Rumble! publica uma integração oficial para outras extensões, e a própria Witchdice usa esse canal. Basta gravar nos metadados do próprio jogador:

```
com.battle-system.friends/metadata_chatlog = { chatlog, created (ISO), sender, targetId: '0000' para a mesa | id do jogador }
```

Isso é uma API pública e documentada (seção "Outside Extension Integration" do store.md da Rumble).

### Conclusão da arquitetura

1. **Motor próprio só para testes FATE.** A Witchdice não oferece como pedir uma rolagem e não rola 4dF. O FATE Roller não terá dados genéricos (d20, d6…): a mesa continua usando a Witchdice para isso. Assim não duplicamos recursos.
2. **Mesmo jeito de avisar a mesa que a Witchdice usa:** cada rolagem FATE gera `OBR.notification.show`, e a mesa vê no mesmo lugar onde já vê as rolagens da Witchdice.
3. **Histórico próprio**, conforme a decisão D7. Não há como gravar no histórico da Witchdice sem invadir o banco dela.
4. **Opcional (Fase 4, desligado por padrão):** espelhar o resultado no chat da Rumble! pelo canal documentado acima, se a mesa usar a Rumble.
5. **Convivência:** chaves de metadados com prefixo próprio (`com.fate-roller/…`); nunca ler nem gravar `com.witchdice.*`.

## 7. Registro da Fase 1 (2026-11-28)

Versões instaladas: Vite 8.4, Preact 11.2, TypeScript 7.0, Vitest 5.1, `@owlbear-rodeo/sdk` 3.1.0.

Feito e verificado localmente:
- `npm test`: 6/6 (manifesto válido e arquivos citados existem; IndexedDB grava/lê/sobrescreve; modo local fora do Owlbear).
- `npm run build`: sem erros de tipo nem de build.
- Servidor de desenvolvimento: `manifest.json`, `/`, `background.html` e `icon.svg` respondem 200 com `Access-Control-Allow-Origin: https://www.owlbear.rodeo`; outras origens não recebem o cabeçalho.
- Interface no navegador com 380×640: sem erros no console, sem rolagem horizontal.

Falta validar no Owlbear (seção 5): o nome e o papel aparecem, e o rodapé "Página de fundo: ativa desde …" aparece. Esse rodapé confirma que popover e página de fundo compartilham o IndexedDB.

Observações:
- `npm audit` acusa `uuid < 11.1.1` (moderado), que vem do SDK oficial. O aviso trata só de v3/v5/v6 com buffer, e o SDK usa apenas `v4` (conferido em `MessageBus.js` e `GenericItemBuilder.js`). Sem impacto; não forçamos a atualização.
- O SDK acessa `window` assim que é importado. Por isso, os testes que o importam rodam em jsdom.

## 8. Execução e distribuição (investigado em 2026-11-28)

Fontes: docs oficiais lidas no navegador ("Hosting your Extension", "Rooms"); os 100 manifestos do catálogo oficial e os cabeçalhos HTTP reais de cada hospedagem.

### Fato decisivo: `localhost` não serve para os jogadores

- "A room will have a name, background and a list of **enabled extensions**" (docs/rooms). A extensão é ativada na **sala**, e o iframe dela roda no **navegador de cada participante**.
- `http://localhost:5173` sempre aponta para o computador de quem está abrindo. No navegador de um jogador, é o computador dele, não o seu. Lá não tem servidor, então a extensão não carrega para ele.
- Conclusão: um executável que sobe o Vite resolve só o **seu** fluxo de desenvolvimento. Não faz a extensão funcionar para a mesa.

### Opção 1 — Executável/atalho local (para desenvolvimento)

| Variante | Custo | Limitações |
|---|---|---|
| `iniciar.cmd` (script de duplo clique: confere Node, porta 5173 e `node_modules`, e inicia o Vite) | Zero; nada novo para instalar | Precisa de Node instalado, e só serve para quem desenvolve |
| `.exe` de verdade (Node SEA ou similar) | Zero | Continua precisando do Node e do projeto. O Windows SmartScreen e alguns antivírus desconfiam de `.exe` sem assinatura digital, e assinar custa caro. Não traz vantagem sobre o `.cmd` |
| Túnel HTTPS (cloudflared/ngrok) expondo o seu localhost | Grátis no plano básico | Depende do seu PC ligado durante a sessão. Nas versões gratuitas a URL muda a cada execução: seria preciso reconfigurar a sala, e os jogadores perderiam as fichas salvas (veja "origem" abaixo). **Não recomendado** |

### Opção 2 — Hospedagem pública HTTPS (para a mesa)

O FATE Roller é **100% estático**: HTML, JS e CSS, sem backend (decisões D4 e D7). Qualquer hospedagem estática atende, e todas abaixo têm plano gratuito.

| Hospedagem | Uso no catálogo oficial | CORS (testado) | Mudança no projeto |
|---|---|---|---|
| **Cloudflare Pages** (`*.pages.dev`) | 3 extensões | `Access-Control-Allow-Origin: *` | **Nenhuma**: serve na raiz, e o manifesto atual (`/`, `/icon.svg`, `/background.html`) funciona como está |
| Vercel (`*.vercel.app`) | 5 | `*` | Nenhuma |
| Render (`*.onrender.com`, exemplo da doc oficial) | 10 | Configurável no painel | Nenhuma |
| GitHub Pages (`usuario.github.io/repo/`) | 5 | `*` | Serve num **subcaminho**: exige `base: "/repo/"` no Vite e o prefixo `/repo/` em todos os caminhos do manifesto (conferido em 4 extensões do catálogo) |

A documentação oficial diz que o Owlbear faz requisições "safe", então os cabeçalhos CORS provavelmente nem são necessários. Mesmo assim, todas as opções acima já os enviam.

**Origem e armazenamento.** As fichas ficam no IndexedDB, que é separado por **origem** (o domínio). Por isso:
- as fichas criadas em `localhost` não aparecem na versão hospedada;
- **mudar de domínio no futuro faz todos os jogadores "perderem" as fichas** (elas ficam presas na origem antiga). Por isso a doc oficial recomenda fortemente um domínio próprio, de uns R$ 50–100/ano, e o export/import JSON da Fase 2 vira a rede de segurança.

### Arquitetura recomendada

1. **Produção (a mesa): Cloudflare Pages**, publicando a pasta `dist` gerada por `npm run build`. Não muda nenhum código nem a arquitetura atual. Custo zero com a URL `*.pages.dev`; domínio próprio é opcional e recomendado antes da mesa começar a guardar fichas de verdade.
   - Como publicar: (a) conectar um repositório GitHub, e cada `git push` publica sozinho; ou (b) sem GitHub, rodar `npx wrangler pages deploy dist` direto do seu PC.
   - Na sala do Owlbear, o mestre adiciona `https://<nome>.pages.dev/manifest.json` uma vez, e todos os jogadores passam a usar.
2. **Desenvolvimento (só você): `iniciar.cmd`** de duplo clique, com mensagens claras. Sem `.exe`.
3. Você testa mudanças em `localhost` numa sala de teste, e a sala da mesa usa a URL publicada.

## 9. Preparação para desenvolvimento local e Cloudflare Pages (2026-11-28)

Etapa feita entre a Fase 1 e a Fase 2. Não mudou a arquitetura nem o funcionamento da extensão, e nada foi publicado.

### `iniciar.cmd` (raiz do projeto)

Duplo clique abre uma janela que:
1. confere o Node.js: precisa existir e ter a versão que o Vite 8 exige (`^20.19` ou `>=22.12`);
2. confere a porta 5173:
   - se já houver um FATE Roller rodando (o manifesto em `localhost:5173` responde "FATE Roller"), avisa e **não abre outra instância**;
   - se outro programa estiver usando a porta, mostra o PID dele e para;
3. roda `npm install` se `node_modules` estiver faltando;
4. inicia o Vite e mostra a URL do manifesto;
5. fica aberta até você apertar uma tecla, inclusive em caso de erro.

As mensagens não têm acentos de propósito, porque o console do Windows nem sempre está em UTF-8. O arquivo usa quebras de linha CRLF.

**Testes feitos:**

| Cenário | Resultado |
|---|---|
| Porta livre, dependências instaladas | Subiu; manifesto respondeu 200 |
| Rodar de novo com o servidor já aberto | "ja esta rodando", sem segunda instância |
| Porta ocupada por outro programa | Erro com o PID do processo |
| Sem `node_modules` (cópia temporária do projeto, apagada depois) | `npm install` rodou e o servidor subiu |

Bug encontrado e corrigido durante os testes: o Vite escuta em IPv6 (`[::1]:5173`), e `netstat -p tcp` só lista IPv4. O script agora usa `netstat -ano`.

### Build para publicação

`npm run build` gera `dist/` com: `index.html`, `background.html`, `manifest.json` (idêntico a `public/manifest.json`), `icon.svg` e `assets/*` (JS e CSS).

Verificação "na raiz do domínio", com `dist/` servida por `vite preview`, como o Cloudflare fará: todos os caminhos do manifesto (`/`, `/icon.svg`, `/background.html`), dos HTML e dos chunks JS responderam **200** com o tipo correto. A interface compilada abriu sem erros no console.

### Configuração do Cloudflare: nenhum arquivo novo

- **`wrangler.toml`**: não é necessário. O upload pelo painel e a integração com GitHub são configurados no próprio painel.
- **Versão do Node no build**: o build do Cloudflare Pages (v3) usa Node **22.23.4** por padrão, compatível com o Vite 8. Se um dia for preciso fixar a versão, basta criar `.node-version` com `22` ou definir a variável `NODE_VERSION` no painel. Atenção: o v3 **não lê** `engines` do `package.json`.
- **`_headers` (CORS)**: não é necessário. A doc do Owlbear diz que as requisições são "safe", e as extensões do catálogo hospedadas em `pages.dev` já respondem com `Access-Control-Allow-Origin: *`. Se aparecer erro de CORS, crie `public/_headers` com:
  ```
  /*
    Access-Control-Allow-Origin: https://www.owlbear.rodeo
  ```

### ⚠️ Decisão a tomar antes da primeira publicação

Pela documentação do Cloudflare: "If you choose Direct Upload, you cannot switch to Git integration later". Um projeto novo ganha **outro endereço `*.pages.dev`**, ou seja, outra origem. Nesse caso os jogadores deixam de ver as fichas salvas no IndexedDB, e a sala precisa ser reconfigurada.

Escolha uma das opções:
- **(A) Se vai usar GitHub em algum momento, já comece com a integração Git.**
- (B) Comece com upload manual, mas use um **domínio próprio** desde o início: o domínio pode ser apontado para um novo projeto sem trocar de origem.
- (C) Upload manual com `*.pages.dev`, aceitando que uma migração futura exigiria que todos exportassem e importassem as fichas em JSON.

### Procedimento — publicação manual (sem instalar nada)

1. Na pasta do projeto, rode `npm run build`.
2. Entre no painel da Cloudflare → **Workers & Pages** → **Create** → **Pages** → **Upload assets** (Direct Upload).
3. Dê um nome ao projeto, por exemplo `fate-roller`. Ele vira `https://fate-roller.pages.dev`, e **não dá para mudar depois**.
4. Arraste a **pasta `dist`** (ou um zip dela) e clique em **Deploy**.
5. Confira se `https://fate-roller.pages.dev/manifest.json` abre no navegador.
6. No Owlbear, o mestre adiciona essa URL em **Add Custom Extension** e ativa a extensão na sala.
7. Para atualizar: rode `npm run build` e envie de novo a pasta `dist` no mesmo projeto (**Create deployment**).

Opcional, pelo terminal: `npx wrangler pages deploy dist --project-name fate-roller`. Na primeira vez o Wrangler é baixado e pede login na Cloudflare.

### Procedimento — integração com GitHub (futuro)

1. Crie um repositório no GitHub e envie o projeto (`git push`).
2. Cloudflare → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → escolha o repositório.
3. Configuração de build: **Framework preset** = None (ou Vite), **Build command** = `npm run build`, **Build output directory** = `dist`.
4. A partir daí, cada push na branch principal publica sozinho, e cada branch ou PR ganha uma URL de pré-visualização.

**Privacidade (resolvido em 2026-11-28):** o `.gitignore` agora tem `*.pdf`. O PDF real de teste continua só na máquina local e não vai para o GitHub (conferido com `git check-ignore`). Ele também **não** entra no `dist/`, porque só o conteúdo de `public/` é copiado.

### Decisões do usuário (2026-11-28)

- Publicação: **GitHub integrado ao Cloudflare Pages desde o início** (opção A). Nada de upload manual.
- Ainda não criar contas, repositórios remotos nem projetos Cloudflare, e não publicar.

## 10. Registro da Fase 2 — Importação de fichas (2026-11-28)

### O que foi implementado

- **Importar PDF**: o jogador escolhe o arquivo, a extensão lê os campos de formulário (AcroForm) e abre a tela **Revisar ficha importada**.
- **Revisão**: mostra o modelo reconhecido, avisos e uma prévia da página 1 do PDF ("Ver PDF", desenhada só quando aberta). Os campos preenchidos que o modelo não reconheceu aparecem numa lista para cópia manual.
- **Edição**: nome, conceito, dificuldade e outros aspectos (adicionar e remover). Perícias com nível escolhido na escada (+1 Regular a +8 Lendário), também com adicionar e remover. Ainda façanhas, extras e descrição.
- **Confirmação**: só salva ao clicar em "Confirmar ficha". Nome vazio **bloqueia**. Os outros problemas são **avisos**: pirâmide irregular, perícia repetida, perícia sem nome, ficha sem perícias e nível fora da escada.
- **Várias fichas por jogador**: há um seletor de ficha ativa (aparece quando existe mais de uma), e a ficha ativa é lembrada.
- **Backup JSON**: "Baixar JSON" (`<nome>.fate.json`), "Copiar JSON", "Importar JSON" (pede confirmação antes de substituir uma ficha com o mesmo id) e "Nova ficha em branco".
- **Excluir ficha**, com confirmação.
- PDF sem campos preenchíveis ou de modelo desconhecido: abre o editor vazio, com aviso, para o preenchimento manual.

### Arquitetura (mesma estrutura da Fase 1)

| Arquivo | Papel |
|---|---|
| `src/sheet/ladder.ts` | Escada de adjetivos (Terrível −2 … Lendário +8) e comparação sem acento nem maiúscula |
| `src/sheet/model.ts` | Tipo `Sheet`, avisos, bloqueio, limpeza e ordenação das perícias |
| `src/sheet/profiles.ts` | **Perfis declarativos de ficha** e `importFields()`. Para um modelo novo, basta acrescentar um perfil em `PROFILES` (nomes dos campos de texto, regex de aspectos, regex de perícias). O perfil escolhido é o que reconhece mais campos de perícia |
| `src/pdf/readPdf.ts` | pdf.js carregado sob demanda; erros tipados (`not-pdf`, `too-large`, `encrypted`, `corrupt`); prévia da página 1 |
| `src/sheet/json.ts` | Exportação e importação JSON com validação estrita, porque o arquivo pode vir de fora |
| `src/sheet/store.ts` | Fichas no IndexedDB (store `sheets`) e a ficha ativa (`meta`) |
| `src/storage/db.ts` | Banco na v2 (+ store `sheets`). A migração só cria stores e nunca apaga |
| `src/ui/useSheets.ts`, `CharacterCard.tsx`, `SheetEditor.tsx` | Interface |

Dependências novas: `pdfjs-dist` 6.5 (produção) e `pdf-lib` 1.17 (**só desenvolvimento**, para gerar PDFs de teste).

### Decisões técnicas novas

| # | Decisão | Por quê |
|---|---|---|
| D10 | O nível vem do **nome do campo** (`Ótimo1` → +4), não do texto da perícia | Funciona com qualquer personagem e qualquer perícia |
| D11 | Build **legacy** do pdf.js também no navegador | O build moderno da v6 usa `Promise.try`, que só existe no Chrome 128+, Firefox 134+ e Safari 18.2+ |
| D12 | pdf.js em chunk separado (500 kB + worker de 1,3 MB), baixado **só ao importar** | A abertura da extensão continua leve (33 kB de código próprio). O aviso de "chunk > 500 kB" do build é esperado e ficou visível de propósito |
| D13 | Um campo com várias perícias ("Lutar, Atirar") é separado por `,` `;` `/` ou quebra de linha. Uma perícia em dois níveis fica com o maior, com aviso | Jogadores às vezes escrevem assim |
| D14 | A pirâmide irregular é **aviso**, não bloqueio | Mesas usam colunas, marcos e variantes; o jogador decide |
| D15 | O PDF **não é guardado**: só a ficha extraída vai para o IndexedDB | Requisito de armazenamento. A prévia existe apenas durante a revisão |
| D16 | Um backup JSON com id já existente **substitui** a ficha, após confirmação | É a semântica esperada de "restaurar backup" |

Detalhes da API do pdf.js 6 conferidos nos tipos, e diferentes da v4 usada na sondagem inicial: `getFieldObjects()` retorna um **`Map`**, e `destroy()` agora fica em `PDFDocumentLoadingTask`, não mais no documento.

### Testes — `npm test`: 53/53

| Arquivo | Cobre |
|---|---|
| `src/pdf/readPdf.test.ts` (8) | Leitura de campos com acentos em PDF sintético; PDF sem formulário; buffer original preservado; não-PDF, PDF danificado, arquivo vazio, arquivo > 20 MB; **ficha completa** com as 10 perícias e níveis exatos, sem campos sobrando nem avisos |
| `src/sheet/sheet.test.ts` (38) | Escada → modificador (inclusive sem acento e em Unicode NFD); nível pelo nome do campo; aspectos ordenados; campos vazios; várias perícias num campo; perícia duplicada; campos não reconhecidos; modelo desconhecido; PDF sem campos; extensibilidade dos perfis; pirâmide; repetida, inválida, sem nome, sem perícias; bloqueio por nome; limpeza; JSON ida e volta; 9 tipos de JSON inválido; JSON com propriedades e id hostis; persistência (salvar, listar, atualizar, ativa, excluir) |
| `src/storage/db.test.ts` (1) | **Migração do banco v1 → v2 sem perda de dados** |
| `src/foundation.test.ts` (6) | Os da Fase 1 |

A ficha completa é testada com um PDF gerado no próprio teste, com o mesmo layout da ficha oficial e conteúdo fictício; nenhuma ficha real é versionada.

**No navegador** (servidor local, 380×640, com uma ficha de teste local):
- importar → revisar → prévia do PDF → confirmar;
- recarregar a página: a ficha continua lá;
- editar (pirâmide irregular gera aviso; nome vazio bloqueia);
- arquivo falso como PDF → "O arquivo não é um PDF.";
- baixar JSON → excluir → importar JSON: a ficha volta igual;
- JSON de outro programa é recusado;
- duas fichas → aparece o seletor.

Tudo sem erros no console e sem rolagem horizontal. `npm run build` passa.

Bugs encontrados e corrigidos durante a fase:
- campos dentro de `<label>` herdavam a fonte de 12 px;
- um filtro de avisos escondia "perícia sem nome";
- uso de `ref` antes do primeiro render no campo de arquivo.

### Limitações conhecidas

- **PDF protegido por senha**: o código trata o erro (`encrypted`), mas o caso não tem teste automatizado, porque o `pdf-lib` não gera PDF criptografado.
- **PDF escaneado ou "achatado"** (sem campos): não há OCR, conforme o requisito de priorizar campos. O editor manual cobre esse caso.
- **Estresse, consequências e recarga**: o modelo de exemplo não tem esses campos. Eles ficam para quando a ficha da mesa tiver campos assim, ou para uma fase posterior.
- **Só há um perfil** (FATE Básico PT-BR). Um modelo em inglês (Fate Core: "Superb", "Great"…) exige um novo perfil.
- **Dentro do Owlbear, ainda não verificado**: o download de arquivo ("Baixar JSON"), a área de transferência ("Copiar JSON") e o `confirm()` podem depender das permissões do iframe. Há indício de que `confirm()` funciona, porque a Witchdice usa no Owlbear. Se o download for bloqueado, "Copiar JSON" é a alternativa, e vice-versa.
- **Hospedagem**: conferir no Cloudflare se o worker `.mjs` do pdf.js é servido como JavaScript. Workers de módulo exigem o tipo MIME certo.

**Validação no Owlbear (2026-11-28):** o usuário confirmou que as Fases 1 e 2 funcionam dentro do Owlbear Rodeo.

## 11. Registro da Fase 3 — Motor de rolagem 4dF (2026-11-28) — SUBSTITUÍDO

> ⚠️ **Esta seção descreve a primeira versão da Fase 3, que usava 4 dados (4dF), a regra padrão do Fate Core. A mesa usa UM dado (1dF).** O motor foi corrigido; veja a **seção 12**. O texto abaixo fica como registro histórico. Continuam válidos: os Quatro Resultados, a escada, a dificuldade padrão Razoável (+2), a comparação com dificuldade ou oposição, a interface (exceto a quantidade de dados) e o histórico local.

### Regras adotadas e de onde vêm

Conferidas no **Fate Core SRD** (fate-srd.com), base do FATE Básico:

- **Dados** ("Taking Action, Dice, & The Ladder"): 4 dados FATE com faces +, 0 e −, lidas como +1, 0 e −1. A soma vai de −4 a +4. A tabela de probabilidades do SRD (por exemplo, P(−1) = 19,75%) é reproduzida num teste.
- **Quatro Resultados** ("Four Outcomes"):
  - abaixo da oposição: **Falha**;
  - igual: **Empate**;
  - 1 ou 2 acima: **Sucesso**;
  - 3 ou mais acima: **Sucesso com Estilo**.
- **Total** = soma dos dados + nível da perícia + modificadores. **Diferença** = total − dificuldade (ou oposição).
- **Escada**: Terrível −2 … Lendário +8. Valores fora dela aparecem como número; o SRD diz que os resultados podem passar da escada.
- **Dificuldade padrão Razoável (+2)**: é a recomendação do SRD quando o mestre não sabe qual dificuldade escolher.
- **"Outra perícia" (+0)**: perícia que não está na ficha conta como Medíocre (+0). A regra é do Fate Core, mas **não consegui conferir no SRD desta vez** (a página não foi encontrada). A opção pode ser revista sem mexer no motor.

Não há regra alternativa nem configuração de regra na interface. O motor aceita só os valores do FATE Básico.

### O que foi implementado

- **Motor independente** em `src/dice/fate.ts`, puro, sem interface nem Owlbear:
  - `rollFateDie` / `roll4dF`: dados com `crypto.getRandomValues` e **amostragem por rejeição**. Os bytes 0–254 viram 85 de cada face, e o byte 255 é descartado. A distribuição é **exatamente** uniforme.
  - A fonte de bytes é injetável, o que permite testes determinísticos.
  - `resolveRoll(input, dados)`: calcula soma, total, diferença e resultado. É **pura**: a mesma entrada com os mesmos dados dá sempre o mesmo resultado.
  - `classify(diferença)`: os Quatro Resultados.
  - Validação: os dados precisam ser exatamente 4, todos com −1, 0 ou +1. Perícia, modificador e alvo precisam ser inteiros, dentro de limites folgados (modificador entre −20 e +20, alvo entre −10 e +30), para que um erro de digitação como "200" vire mensagem clara, não resultado absurdo.
- **Histórico local** em `src/dice/history.ts`: a store `rolls` do IndexedDB (o banco foi para a **v3**, e a migração só cria stores). Guarda as 100 rolagens mais recentes e sobrevive a recarregar a página. Cada registro tem **só** o necessário para exibir a rolagem: nome do personagem, perícia e nível, dados, modificador, total, alvo, diferença e resultado. Assim o mesmo formato pode ir para a sala na Fase 4 sem levar a ficha.
- **Interface**, no mesmo popover, sem trocar de tela:
  - **Realizar teste**: perícias da ficha ativa (com nível) mais "Outra perícia (+0)". Alternador **Dificuldade / Oposição / Sem alvo**: a dificuldade vem da escada, a oposição é o total do adversário. **Modificador** com botões − e +. O botão mostra o que vai rolar ("Rolar 4dF +3 +2").
  - **Resultado**: os 4 dados (+ azul, − vermelho, branco), o total com o adjetivo da escada e o resultado colorido. O detalhamento lista dados, perícia, modificador, total, alvo e diferença.
  - **Rolagens**: histórico local com personagem, perícia, minidados, alvo, resultado e hora, mais "Limpar histórico" com confirmação.
  - **Sem ficha ativa** (por exemplo, o mestre rolando para um NPC): rola com +0 e o nome do jogador no Owlbear.
  - Animação curta dos dados (0,35 s), desligada quando o sistema pede menos movimento.

**Nada de multiplayer** nesta fase: nenhuma mensagem é enviada à sala.

### Arquivos

| Arquivo | |
|---|---|
| `src/dice/fate.ts` | Motor 4dF (novo) |
| `src/dice/history.ts` | Histórico local (novo) |
| `src/ui/RollCard.tsx`, `src/ui/RollViews.tsx`, `src/ui/useRolls.ts` | Interface do teste, resultado e histórico (novos) |
| `src/dice/fate.test.ts`, `src/dice/history.test.ts` | Testes (novos) |
| `src/App.tsx` | Os cartões provisórios da Fase 1 foram trocados pelos reais |
| `src/storage/db.ts` | Banco v3 (+ `rolls`) |
| `src/styles.css` | Estilos do teste, resultado e histórico |

### Testes — `npm test`: 92/92

| Arquivo | Cobre |
|---|---|
| `src/dice/fate.test.ts` (35) | **Os 256 bytes possíveis**: 85 de cada face, e o 255 rejeitado; só −1, 0 e +1 em 10 mil dados reais; fonte quebrada (sempre 255, fora da faixa, fracionada) gera erro em vez de travar; ordem dos 4 dados; **qui-quadrado com 300 mil dados do CSPRNG** (limite p = 10⁻⁶); **as 81 combinações de 4dF** dão a distribuição 1-4-10-16-19-16-10-4-1 do SRD; total em 6 cenários, inclusive extremos (−26 e +44); sem alvo não há resultado; imutabilidade da entrada; classificação de −10 a +12 com todas as fronteiras (−1, 0, 1, 2, 3); dificuldade e oposição; melhor e pior rolagem possível contra Lendário e Terrível; 6 entradas inválidas; integração com dados simulados e com o CSPRNG |
| `src/dice/history.test.ts` (4) | Ordem, registro sem dados da ficha (lista exata de campos), limite de 100 e limpeza |
| `src/storage/db.test.ts` (1) | Migração do banco v1 → atual sem perda de dados |
| Fases 1 e 2 (52) | Seguem passando, sem alteração |

**No navegador**, com uma ficha de teste local, a 380×640:
- as perícias da ficha aparecem no teste, e a dificuldade padrão é +2 Razoável;
- Lutar +3 com mod +2 contra +2: dados −2, total +3, diferença +1, **Sucesso**. Os números exibidos conferem com o cálculo refeito a partir dos dados mostrados;
- oposição 5: total +2, diferença −3, **Falha**;
- sem alvo com "Outra perícia": só o total, sem resultado;
- modificador `1.5` → "O modificador deve ser um número inteiro."; `99` → "deve estar entre -20 e 20";
- o histórico sobrevive a recarregar a página, e a limpeza funciona;
- sem erros no console e sem rolagem horizontal.

`npm run build` passa. O código próprio foi de 33 kB para 39 kB (15 kB comprimido).

Achado durante a verificação: capturas de tela com o painel do navegador oculto mostram as animações congeladas no meio. O estado real foi conferido com `getAnimations()`: tudo `finished`, dados sem rotação e resultado visível. É um artefato da captura, não um bug.

### Limitações e pendências da Fase 3

- **Invocar aspecto para rolar de novo**: não há botão. O jogador rola outra vez; o +2 de invocação entra pelo modificador.
- **Oposição ativa** é digitada como número (o total do adversário). A rolagem do adversário pela extensão, com a comparação entre as duas, depende de multiplayer (Fase 4).
- O histórico mostra só as rolagens **deste navegador**. As da sala chegam na Fase 4.
- **Ainda não testado dentro do Owlbear**: a Fase 3 só foi verificada no navegador local.

## 12. Correção da Fase 3 — UM dado Fate (1dF), regra da mesa (2026-11-28)

### O que mudou e por quê

O pedido original dizia "4 dados FATE (4dF)", e a primeira versão seguiu isso e o Fate Core SRD. O usuário corrigiu: **a mesa usa um único dado Fate**.

| | Antes (4dF) | Agora (1dF, regra da mesa) |
|---|---|---|
| Dados | 4 dados, soma de −4 a +4 (curva 1-4-10-16-19-16-10-4-1 em 81) | **1 dado**: −1, 0 ou +1, com **1/3 de chance cada** |
| Fórmula | soma dos 4 dados + perícia + modificador | **dado + perícia + modificador** |
| Exemplo (Lutar +3) | de −1 a +7 | dado −1 → **+2**; dado 0 → **+3**; dado +1 → **+4** |

**O que NÃO mudou** (sem regra nova): a comparação total − dificuldade (ou oposição), os **Quatro Resultados** do FATE Básico (diferença < 0 falha; 0 empate; 1–2 sucesso; ≥ 3 sucesso com estilo), a escada de adjetivos, a dificuldade padrão +2, a "Outra perícia (+0)", o modificador e o modo sem alvo.

Consequência prática, só para registro (não é regra nova): com 1dF o total fica sempre a no máximo 1 ponto de perícia + modificador. Sucesso com Estilo exige que perícia + modificador + dado supere o alvo em 3 ou mais, e o modificador (invocações) pesa mais que no 4dF.

### Implementação

- **`src/dice/fate.ts`**: `roll4dF` e `FourDice` foram **removidos**.
  - `RollResult` passa a ter `die: FateDie` no lugar de `dice` e `diceSum`.
  - `resolveRoll(entrada, dado)` recebe um único dado.
  - `rollTest` consome **exatamente 1 byte** aleatório por rolagem.
  - O sorteio não mudou: `crypto.getRandomValues` com rejeição do byte 255. Os bytes 0–254 dão 85 por face, ou seja, exatamente 1/3 cada.
  - `cryptoBytes` ficou mais simples (1 byte por chamada, sem buffer).
- **Histórico** (`src/dice/history.ts`): cada registro guarda **um** dado (`die`).
  - Registros antigos no formato de 4 dados (feitos com a versão anterior) ficam **ocultos, não apagados**, porque seguiam a regra errada. "Limpar histórico" remove todos.
  - O banco continua na v3, sem migração nova.
- **Interface**:
  - um dado grande no Resultado e um mini-dado no histórico;
  - o detalhamento mostra "**Dado**" com o valor (−1, +0 ou +1);
  - o botão diz "Rolar 1dF +3 +2";
  - a animação escalonada de 4 dados foi removida;
  - nenhum texto "4dF" sobrou na interface (conferido na página renderizada).
- **Fichas**: importação, edição, armazenamento e JSON **intocados**. Os testes das Fases 1 e 2 passam sem alteração.

### Testes — `npm test`: 99/99

`src/dice/fate.test.ts` foi reescrito (42 testes):
- **Os 256 bytes**: 85 de cada face, 255 rejeitado (inclusive dois 255 seguidos).
- Só −1, 0 e +1 em 10 mil dados reais.
- **Qui-quadrado com 300 mil dados** do CSPRNG, e cada face a menos de 0,5 ponto percentual de 1/3.
- Fonte quebrada gera erro em vez de travar.
- **Exatamente 1 byte consumido por rolagem.**
- **O exemplo da mesa** (Lutar +3: −1 → +2, 0 → +3, +1 → +4) e mais 6 totais, inclusive os limites (−31 e +41). O total sempre fica a ±1 de perícia + modificador.
- Classificação de −10 a +12 com todas as fronteiras.
- Lutar +3 contra Razoável com os três resultados do dado: Empate, Sucesso, Sucesso.
- Modificador na comparação; oposição; melhor e pior dado contra os extremos da escada.
- 7 entradas inválidas (dado +2, fracionado ou ausente; perícia, modificador e dificuldade inválidos).
- `rollTest` com dado forçado em −1, 0 e +1.

`src/dice/history.test.ts` (4): registro com um único dado (lista exata de campos), limite de 100, e **registro antigo de 4 dados oculto sem ser apagado**, com a limpeza removendo tudo.

### Teste no navegador com o dado controlado

`crypto.getRandomValues` foi substituído **só na página de teste** (byte 0 → −1, 1 → 0, 2 → +1), sem nenhum código de teste no app. Com uma perícia +3 contra +2 Razoável:

| Dado forçado | Dados exibidos | Total | Diferença | Resultado |
|---|---|---|---|---|
| −1 | 1 ("dado menos") | **+2** Razoável | +0 | Empate |
| 0 | 1 ("dado branco") | **+3** Bom | +1 | Sucesso |
| +1 | 1 ("dado mais") | **+4** Ótimo | +2 | Sucesso |

O histórico registrou as três rolagens com um dado cada. Sem erros no console, sem rolagem horizontal, e a página não contém "4dF". `npm run build` passa.

## 13. Fase 4 — Auditoria e decisões (antes de implementar, 2026-11-28)

**Validação da Fase 3 (1dF):** o usuário confirmou que as Fases 1, 2 e 3 funcionam dentro do Owlbear.

### O que a plataforma oferece (fontes: docs oficiais lidas no navegador e tipos do `@owlbear-rodeo/sdk` 3.1.0)

| API | Fato confirmado | Fonte |
|---|---|---|
| `OBR.broadcast.sendMessage(canal, dados, {destination})` | "ephemeral messages"; dados **limitados a 16 KB**; `REMOTE` (padrão) vai para os **outros** jogadores conectados | docs/apis/broadcast |
| `OBR.broadcast.onMessage(canal, cb)` | o evento traz `data` e **`connectionId` de quem enviou** (preenchido pelo Owlbear, não pelo remetente) | docs + tipos |
| Frequência do broadcast | **nenhum limite documentado** → o limite fica do nosso lado | docs (ausência) |
| Persistência do broadcast | **não há**: a mensagem é efêmera, e quem entra depois não recebe o que passou | docs ("ephemeral") |
| `OBR.player.id` | "user ID… **shared if the same player joins a room multiple times**", ou seja, estável entre reconexões | docs/apis/player |
| `OBR.player.getMetadata/setMetadata` | metadados do jogador, compartilhados com os outros; **nenhum limite de tamanho documentado** | docs/apis/player, reference/metadata |
| `OBR.party.getPlayers()` | os **outros** jogadores conectados, com `id`, `connectionId`, `name`, `color`, `role` e `metadata` | docs/apis/party + tipo `Player` |
| `OBR.party.onChange(cb)` | "when any connected player **joins, leaves or changes**" | docs/apis/party |
| `OBR.room.id` | "A unique ID for the current room" | docs/apis/room |
| `OBR.room.setMetadata` | "small bits of stored data"; **total da sala abaixo de 16 kB**, compartilhado com todas as extensões | docs/apis/room |
| `background_url` | "a background script"; validado na Fase 1 (roda e compartilha o IndexedDB com o popover) | docs/reference/manifest + teste real |
| `OBR.action.isOpen / onOpenChange / setBadgeText` | permite saber se o popover está aberto e colocar um **contador** no botão | docs/apis/action |
| Chat nativo | não existe API (seção 2) | tipos |

O que a doc **não** diz e por isso não vou supor: se os metadados de um jogador continuam depois que ele sai, qual o limite de tamanho deles, e se o popover fechado recebe mensagens.

### Decisões

| # | Decisão | Por quê |
|---|---|---|
| D17 | **Tempo real por `OBR.broadcast`**, canal `com.fate-roller/roll`, destino `REMOTE` | É a API de mensagens da plataforma; quem rolou já tem o resultado localmente |
| D18 | **Quem entra depois ou reconecta**: cada jogador publica nos **próprios metadados** (`com.fate-roller/recent-rolls`) as **10 últimas rolagens**. Ao abrir, e a cada `party.onChange`, os demais leem isso de `party.getPlayers()` | É API oficial; cada jogador só escreve no que é seu, então não há conflito de escrita (os metadados da sala teriam disputa entre jogadores e um limite de 16 kB compartilhado). É o mesmo padrão da extensão oficial Dice |
| D19 | **Limitação aceita**: rolagens de quem **já saiu** antes de você entrar não são recuperáveis (os metadados de quem saiu não são garantidos) | Sem backend, não há como guardar sem infraestrutura externa, que foi vetada |
| D20 | **Persistência local por sala**: nova store `roomRolls` no IndexedDB (banco v4), registro com `roomId`, **200 rolagens por sala** | Sobrevive a fechar e reabrir; salas não se misturam |
| D21 | **A página de fundo também escuta e grava**, então rolagens chegam mesmo com o popover fechado. A gravação é idempotente pelo id, então popover e fundo gravando a mesma rolagem não duplicam. Com o popover fechado, o fundo põe um **contador** no botão (`setBadgeText`) | Usa só recursos documentados |
| D22 | **Identidade vem do Owlbear, não da mensagem**: nome, cor e id do jogador são tirados de `party` pelo `connectionId` (broadcast) ou do próprio `Player` (metadados). O nome informado na mensagem só é usado se o remetente ainda não aparecer na lista | Um cliente malicioso poderia mentir o nome |
| D23 | **Validação do receptor**: formato e versão, tamanho máximo do JSON, tipos, limites, dado ∈ {−1, 0, +1}; total, diferença e classificação **recalculados** a partir de dado + perícia + modificador + alvo, com **rejeição** se não baterem. O dado **não é rolado de novo** | O resultado oficial é o de quem rolou; recalcular só detecta mensagem adulterada ou corrompida |
| D24 | **Frequência** (revisada durante a implementação): quem envia faz no máximo **1 rolagem por segundo**, com o bloqueio aplicado **antes** de rolar, para que uma rolagem nunca seja feita e depois deixe de ser enviada. Quem recebe aceita no máximo **20 mensagens a cada 10 s por conexão** (o dobro do envio legítimo, com folga para variação da rede) e descarta o excesso | Não há limite documentado |
| D25 | **Duplicatas**: chave única `sala/id`, e o id da rolagem é um UUID. Broadcast, metadados, popover e fundo podem entregar a mesma rolagem; ela é gravada uma vez só | |
| D26 | **Histórico local (Fase 3) mantido** como "Minhas rolagens", separado da área "Rolagens da sala". A própria rolagem vai para os dois, mas cada lista mostra cada rolagem uma vez | Pedido: não remover o histórico local |
| D27 | **O que é transmitido**: id, horário, id e nome do jogador, nome do personagem, nome e nível da perícia, dado, modificador, total, alvo, diferença e classificação. **Nunca** ficha, aspectos, descrição, PDF ou o que vier dele | Requisito de privacidade |

## 14. Registro da Fase 4 — Multiplayer (2026-11-28) — ✅ CONCLUÍDA

### Arquitetura

```
Jogador A (popover)                                   Jogador B
  1dF local ──► histórico pessoal (rolls)                 popover aberto: broadcast ─┐
       │                                                  página de fundo: broadcast ┤─► valida ─► roomRolls (B)
       ├─► roomRolls (A) ─────────────┐                   party.onChange (snapshot) ─┘      (sala/id, sem duplicar)
       ├─► OBR.broadcast REMOTE ──────┼──────────────────►
       └─► OBR.player.setMetadata ────┘ (10 últimas: quem entra depois / reconecta lê via party.getPlayers)
```

- `src/sync/protocol.ts`: formato (`SharedRoll`, mensagem v1), `toSharedRoll` (copia campo a campo, nada da ficha), validação do receptor (`parseRollMessage`, `parseSharedRoll`, `parseSnapshot`) e `RateLimiter`.
- `src/sync/roomHistory.ts`: store `roomRolls` (IndexedDB v4), chave `sala/id`, a primeira gravação vale, 200 por sala.
- `src/sync/roomSync.ts`: a sincronização em si, independente do SDK (interface `RoomBus`). Cuida de start (recupera snapshots), receive, publish e da identidade pela `party`.
- `src/sync/obrBus.ts`: implementa o `RoomBus` com as APIs oficiais.
- `src/background.ts`: a página de fundo grava as rolagens recebidas com o popover fechado e mostra um **contador** no botão da extensão. Rolagens recuperadas ao iniciar não contam como novas.
- `src/ui/useRoomRolls.ts` e `RoomHistoryCard` (em `RollViews.tsx`): área "**Rolagens da sala**", com a cor do jogador vinda do Owlbear. As próprias rolagens têm borda de destaque e a etiqueta "você". O histórico pessoal continua, agora em "**Minhas rolagens (este navegador)**", recolhível.
- `src/storage/db.ts`: v4. Um banco aberto em outra página (popover ou fundo) é **fechado ao receber `versionchange`**, para não travar a atualização do esquema. Nenhuma store é apagada.
- `src/ui/useRolls.ts`: limite de 1 rolagem por segundo antes de rolar; devolve o registro para ser compartilhado.

Fora do Owlbear (modo local), a área da sala não aparece e nada é enviado.

### APIs oficiais usadas

`OBR.broadcast.sendMessage` (REMOTE) e `onMessage`; `OBR.player.id`, `getName`, `getColor`, `getConnectionId`, `getMetadata` e `setMetadata`; `OBR.party.getPlayers` e `onChange`; `OBR.room.id`; `OBR.action.isOpen`, `onOpenChange` e `setBadgeText`; `OBR.onReady`. Nada de metadados da sala.

### Testes — `npm test`: 156/156

| Arquivo | Cobre |
|---|---|
| `src/sync/protocol.test.ts` (36) | Ida e volta por JSON; **só campos da rolagem** (aspectos, descrição e PDF não vazam); rolagem sem alvo; tamanho real abaixo do limite; **24 mensagens inválidas** (tipos errados, versão, dado +2 ou texto, total, diferença e classificação adulterados, faixas, id perigoso, data no futuro ou NaN, nomes vazios ou gigantes, mensagem > 2048, valor não serializável); o receptor não rola de novo; snapshot com entradas ruins; limite de frequência (janela, liberação, por remetente, esquecer quem saiu, ritmo legítimo) |
| `src/sync/roomSync.test.ts` (21) | Vários clientes, **cada um com o próprio IndexedDB**, ligados por uma rede em memória que segue a semântica documentada. Dois testes de **controle** provam o isolamento (sem rede, a rolagem não chega). Cobre: A→B e B→A; 3 jogadores; identidade pela `party` mesmo com nome falso; duplicatas (5 entregas; broadcast + snapshot); ids únicos; separação de salas (entre clientes e no mesmo navegador); entrada tardia; **limitação de quem já saiu**; reconexão recuperando o que passou na ausência; remetente identificado depois de sair; lixo na rede; total adulterado; inundação (30 → 20); snapshot com lixo; persistência ao fechar e reabrir; limite de 200; snapshot com 10 rolagens e sem campos locais |
| Fases 1–3 (99) | Seguem passando, sem alteração |

Esses testes exercitam o código real de sincronização e armazenamento sobre uma rede simulada. A validação na rede real foi feita no Owlbear (abaixo).

**Teste real no Owlbear Rodeo (aprovado):** o usuário executou o roteiro com múltiplas sessões (Mestre e Jogador em sessões independentes, e depois um terceiro participante) e relatou que **todos os passos passaram**: rolagens nos dois sentidos em tempo real, contador com o popover fechado, histórico preservado ao fechar e reabrir e ao recarregar, recuperação por quem entrou depois, e saída de participante.

**No navegador local** (fora do Owlbear): a área da sala fica escondida; o histórico pessoal funciona; o limite de 1 por segundo mostra "Aguarde um instante entre rolagens."; sem erros no console; sem rolagem horizontal. `npm run build` passa.

### Limitações

- **Quem entra depois só recupera as 10 últimas rolagens de cada jogador que ainda está na sala.** Rolagens de quem já saiu não são recuperáveis, porque o Owlbear não guarda broadcasts e os metadados de quem saiu não são garantidos. A alternativa exigiria backend (vetado) ou os metadados da sala (16 kB compartilhados com todas as extensões e escritos por vários jogadores ao mesmo tempo, com risco de perder rolagens).
- **Relógios diferentes**: a hora exibida é a do computador de quem rolou. Rolagens com data mais de 10 minutos no futuro são recusadas.
- **Popover fechado**: depende da página de fundo, que você já validou na Fase 1. Se o Owlbear descarregar a página de fundo em algum caso, as rolagens desse período só voltam pelo snapshot (as 10 últimas de cada jogador).
- **Limite de tamanho dos metadados do jogador**: não é documentado. O snapshot ocupa cerca de 4 kB (10 rolagens).
- O limite de frequência do lado de quem recebe é por **conexão**. Um cliente malicioso com várias conexões multiplicaria o limite, mas cada conexão aparece como um jogador na sala.

### Procedimento do teste real (duas sessões, depois três)

Preparação: rode `iniciar.cmd` (ou deixe o servidor em `http://localhost:5173`). Na sala de teste, a extensão já está adicionada (`http://localhost:5173/manifest.json`). **Recarregue a sala** para carregar o código novo.

| # | Sessão A — Mestre (navegador normal) | Sessão B — Jogador (janela anônima ou outro navegador, mesmo PC) | Esperado |
|---|---|---|---|
| 1 | Abra a extensão | Entre pelo link da sala e abra a extensão | Os dois veem "Rolagens da sala" vazia |
| 2 | Role (por exemplo, Lutar contra Razoável) | (popover aberto) | B vê a rolagem **na hora**, com o nome e a cor do Mestre, o dado, o total e o resultado. Em A, a rolagem aparece com borda e "você" |
| 3 | (popover aberto) | Role | A vê a rolagem de B na hora |
| 4 | **Feche** o popover | Role duas vezes | O botão da extensão em A mostra o contador **2** |
| 5 | Reabra o popover | Feche e reabra o seu | O contador some. Os dois veem as 4 rolagens, sem duplicatas, e em ordem |
| 6 | Recarregue a página da sala | — | O histórico da sala continua lá |
| 7 | Sessão C (outro navegador ou perfil) entra na sala e abre a extensão | — | C vê as rolagens **recentes de A e B** (até 10 de cada) |
| 8 | — | B rola uma última vez e **sai** da sala | A e C mantêm todas as rolagens de B, inclusive a última, com o nome e a cor de B. Quem entrar na sala **depois** da saída de B não verá as rolagens dele (limitação documentada) |
| 9 | C fecha a aba e entra de novo na sala | — | C continua com o histórico que já tinha (reconexão) e recebe as rolagens novas de A |

No teste anote, para cada passo, se o resultado bateu e qualquer erro no console (F12 → Console, filtrando "FATE Roller").

### Encerramento da Fase 4 (2026-11-28)

**Status: CONCLUÍDA.** Testes automatizados 156/156 e teste real com múltiplas sessões no Owlbear aprovado pelo usuário. Nenhum ajuste foi necessário depois do teste real.

Auditoria final, antes do commit:
- **Escopo**: pelos horários de modificação, a Fase 4 alterou só `src/sync/*` (novo), `src/background.ts`, `src/App.tsx`, `src/storage/db.ts`, `src/styles.css`, `src/ui/RollViews.tsx`, `src/ui/useRolls.ts`, `src/ui/useRoomRolls.ts` (novo) e este documento.
- **Regra 1dF**: `src/dice/fate.ts` não foi alterado na Fase 4; `total = dado + perícia + modificador`, com um único `rollFateDie` por rolagem.
- **Fichas**: `src/sheet/*`, `src/pdf/*`, `SheetEditor`, `CharacterCard` e `useSheets` não foram alterados desde a Fase 2.
- **Privacidade**: só dois caminhos saem para a rede. O broadcast envia `toSharedRoll`, copiado campo a campo. O snapshot envia as rolagens armazenadas sem os campos locais. O código de `src/sync/` não importa nada de fichas, e os testes conferem a lista exata de campos transmitidos.
- **Validação técnica** (executada de novo nesta data): `tsc --noEmit` terminou com código 0; `npm test`: 8 arquivos, **156/156**; `npm run build` terminou com código 0, só com o aviso esperado de tamanho do pdf.js (D12).

## 15. Fase 5 — Ficha integrada e painel compacto (2026-11-29) — implementada, **aguardando teste no Owlbear**

### Escopo adotado (decidido pelo usuário)

O objetivo é consultar, editar e rolar pela ficha **sem sair do Owlbear**. Ficaram **fora** desta fase, por decisão do usuário:
- sistema de desafios do mestre;
- invocações automáticas e regras automáticas de Fate;
- sincronização de fichas;
- vínculo com tokens e barras de estresse;
- permissões novas.

Do planejamento técnico anterior, entraram as etapas 5.2a, 5.1/5.2b e 5.3, mais a parte estrutural da 5.6 (recursos), **sem regras automáticas**.

### Decisões

| # | Decisão | Por quê |
|---|---|---|
| D28 | **Ficha v2 por normalização na leitura** (`normalizeSheet`): `stunts` passa de texto a lista `{ name, text }`, e entram `fatePoints`, `refresh`, `stress`, `consequences` e `revision`. **Nenhuma migração do IndexedDB**: o registro v1 só é regravado (como v2) quando o jogador edita | Migração não destrutiva. Fichas antigas continuam abrindo |
| D29 | **A estrutura padrão vem da ficha impressa** (texto da página do PDF de exemplo, não dos campos): Estresse Físico e Mental com caixas 1–4; Consequências Suave 2, Suave 2, Moderada 4, Severa 6; Recarga e Pontos de Destino | Não inventar regra: é o que a ficha da mesa mostra. **Tudo é editável** (rótulos, valores, quantidade de caixas, trilhas e espaços) e **nada é aplicado automaticamente** |
| D30 | **Gravação com controle de versão**: `saveSheet` só grava se `revision` não mudou desde a leitura. A leitura e a escrita acontecem numa **única transação** (`dbUpdate`). Uma versão desatualizada gera `SheetConflictError` | Duas abas ou janelas editando a mesma ficha não se sobrescrevem em silêncio |
| D31 | **Salvamento automático** (`sheet/autosave.ts`): grava **800 ms** depois da última edição. Grava **na hora** ao esconder ou fechar a página (`visibilitychange` e `pagehide`), ao trocar de ficha, abrir o editor completo, importar ou excluir. Estados visíveis: *Salvo*, *Alterações pendentes…*, *Salvando…*, *Erro ao salvar* (com "Tentar de novo"; a edição nunca é descartada) e *Conflito* (o jogador escolhe "Usar a versão salva" ou "Manter as minhas alterações"; até lá **nada é gravado**) | Requisitos de salvamento automático |
| D32 | **Painel**: o cartão Personagem vira cabeçalho (nome, status de gravação, **PD** com − e +, **última rolagem do personagem**) mais seis seções `<details>` **recolhidas por padrão**: Aspectos, Perícias, Proezas, Recursos, Extras e Descrição. Cada seção tem "Editar" e "Concluir". Recursos ficam sempre interativos (marcar caixa, digitar consequência). Quais seções estão abertas fica guardado no `localStorage` (só conveniência; funciona sem ele) | Compacto, e com edição sem tela cheia |
| D33 | **Rolar pela perícia**: cada perícia é um botão que **pré-seleciona** a perícia no cartão "Realizar teste" existente (escolha por **nome**, para sobreviver às edições) e leva o foco ao botão Rolar. Usa o mesmo `rollTest` (1dF) e a mesma publicação na sala | Nenhum segundo motor; o multiplayer fica intacto |
| D34 | **Modo expandido**: botão "Expandir/Compactar" (só dentro do Owlbear) usando `OBR.action.setWidth` e `setHeight` (confirmados nos tipos do SDK): 380×640 ↔ 760×860. Com largura ≥ 640 px o layout vira **duas colunas** (ficha / teste, resultado e histórico). A preferência fica guardada | Recurso oficial; nada fora do SDK |
| D35 | O **editor completo** continua existindo (revisão da importação de PDF e "Mais opções → Editor completo"). Nele, as proezas são editadas como texto "Nome - descrição" por parágrafo e convertidas em lista | Nenhuma função removida |
| D36 | JSON de backup **v2** (recursos e proezas em lista); **v1 continua importável**; os campos novos são validados estritamente | Fronteira de confiança |

### Arquivos

- **Novos**: `src/sheet/autosave.ts`, `src/ui/SheetPanel.tsx`, `src/sheet/autosave.test.ts`, `src/sheet/v2.test.ts`, `src/ui/panel.test.tsx`
- **Alterados**:
  - `src/sheet/model.ts`, `json.ts`, `store.ts`, `profiles.ts`
  - `src/storage/db.ts` (+ `dbUpdate`)
  - `src/ui/useSheets.ts`, `CharacterCard.tsx`, `RollCard.tsx`, `SheetEditor.tsx`
  - `src/App.tsx`, `src/obr.ts`, `src/styles.css`
  - testes `src/sheet/sheet.test.ts` e `src/pdf/readPdf.test.ts` (asserções adaptadas ao novo formato; nenhum teste removido)
- **Não alterados** (conferido com `git diff`): `src/dice/fate.ts` (1dF), `src/dice/history.ts`, `src/sync/*`, `src/background.ts`, `public/manifest.json`

### Testes — `npm test`: 192/192 (eram 156)

| Arquivo | Cobre |
|---|---|
| `src/sheet/autosave.test.ts` (7) | Digitação rápida → **uma** gravação com o texto final; gravação imediata; edição durante uma gravação não vira conflito; **conflito** sem sobrescrever e bloqueio até a decisão; "manter a minha"; "usar a salva"; erro mantém a edição para tentar de novo |
| `src/sheet/v2.test.ts` (15) | Ficha v1 convertida sem perder campos; **registro v1 do IndexedDB lido como v2 e intacto até ser editado**; valores corrompidos → padrões seguros; estrutura padrão igual à da ficha impressa; proezas texto ↔ lista; JSON v2 ida e volta; **JSON v1 importável**; 7 JSON inválidos recusados |
| `src/ui/panel.test.tsx` (14) | Seções recolhidas por padrão; estado lembrado; sem `localStorage`; edição no lugar (proezas); PD não fica negativo; caixas de estresse; consequência editável direto; estrutura configurável (caixa, valor, trilha, consequência); **perícia → teste pré-selecionado → mesmo 1dF**; perícia renomeada não quebra; **privacidade** (nenhum texto da ficha nem campo de recursos na mensagem da sala); **modo expandido** chama `setWidth` e `setHeight`; tamanho compacto = manifesto |
| `src/sheet/sheet.test.ts` | A persistência agora também verifica que **uma cópia desatualizada é recusada** |
| Fases 1–4 | Mesmas contagens por arquivo e todas passando |

`tsc --noEmit`: OK. `npm run build`: OK (código próprio de 40 para 56 kB, 19,6 kB comprimido).

**No navegador local** (380×640 e 760×860):
- fichas v1 reais do navegador abriram com as 3 proezas convertidas e sem regravar;
- PD, caixa e consequência deram **uma** gravação (revisão 1), com os estados pendente → salvo;
- recarregar a página manteve tudo, inclusive as seções abertas;
- a perícia Lutar foi pré-selecionada, e o 1dF forçado em +1 deu total +4;
- **conflito real entre duas abas**: nada foi sobrescrito, e "manter as minhas" gravou a revisão 3;
- duas colunas a 760 px sem rolagem horizontal;
- a importação de PDF continua funcionando (as proezas já viram lista);
- sem erros no console.

Bugs encontrados e corrigidos durante a fase:
- testes do salvamento automático: os temporizadores falsos travavam o IndexedDB simulado; passaram a usar temporizadores reais curtos, estáveis em 5 execuções;
- foco no botão Rolar usava `requestAnimationFrame`, que não roda com o iframe oculto; agora usa `setTimeout`;
- colisão de classe CSS entre o status "Conflito" e o aviso de conflito;
- botão "Editar" sobreposto aos recursos.

### Testes manuais que faltam no Owlbear

1. Abrir uma ficha **antiga** (da Fase 2/3) dentro do Owlbear e conferir proezas, recursos padrão e nenhuma perda.
2. Editar PD, estresse e uma consequência; **fechar o popover logo depois** (menos de 1 s) e reabrir: tudo salvo.
3. Clicar numa perícia → o teste vem pré-selecionado → rolar → **a sala recebe** (segunda sessão).
4. **Expandir e compactar**: confirmar que o Owlbear aceita 760×860 (ou o limite que ele impuser) e que o layout vira duas colunas.
5. Abrir a sala em **duas abas** com o mesmo navegador, editar a mesma ficha nas duas e ver o aviso de conflito.
6. Importar um PDF novo e conferir a lista de proezas na revisão.

### Limitações conhecidas

- **Não há sincronização de fichas entre dispositivos**, por decisão. Para levar a ficha a outro computador, use o JSON.
- "Manter as minhas alterações" vale para **a ficha inteira** da janela atual, não campo a campo.
- A conversão de proezas em texto para lista depende do formato "Nome - descrição" com parágrafos separados por linha em branco. Fora disso, o texto vai inteiro para a descrição, com nome vazio, e pode ser corrigido no painel.
- O Owlbear pode limitar o tamanho do modo expandido (a documentação fala em "max width/height"). Ainda não foi testado dentro dele.
- Nenhuma regra de recarga, invocação ou consequência é aplicada: são só registros editáveis.

## 16. Redesign visual e de UX (2026-11-29)

Reformulação só de apresentação e de experiência. **Não mudaram**: o motor 1dF, a classificação, a sincronização, o modelo e o formato dos dados, o funcionamento do salvamento automático e a compatibilidade com fichas antigas. Nenhuma dependência nova.

### Problemas encontrados (inspeção no navegador, 380×640)

1. **O personagem aparecia 3 vezes**: na barra do jogador, no seletor de ficha e no título. "PERSONAGEM", "Mestre" e "fora do Owlbear" competiam com ele.
2. **O teste ficava fora de vista**: "Realizar teste" vinha **depois** da ficha inteira. A página tinha 1.183 px e crescia muito com seções abertas.
3. **Perícias não pareciam clicáveis**: eram chips com cara de etiqueta, o nível aparecia pequeno, e as linhas quebravam ("Vigor" sozinho).
4. **Edição**: "Editar" flutuava numa linha própria em cada seção, e o modo de edição não se distinguia visualmente.
5. **Recursos**: os pontos de destino apareciam duplicados; as caixas de estresse estavam apagadas, com cara de desabilitadas; as consequências pareciam uma pilha de campos de formulário.
6. **Excesso de cartões iguais** (inclusive cartão dentro de cartão em "Minhas rolagens"), textos de 11 px e uma informação de depuração ("Página de fundo…") no rodapé.

### Mudanças

- **Estrutura**:
  - **cabeçalho fixo e compacto**: o personagem com o seletor embutido (nome + chevron), o status de gravação em ponto colorido mais texto, o menu "⋯" com as opções e, na linha de baixo, **Pontos de destino** e a **Última rolagem**;
  - **abas "Ficha | Rolagem"** na largura compacta;
  - **duas colunas** a partir de 640 px (modo expandido), sem abas;
  - rodapé discreto com o jogador e o papel, e um indicador de sincronização no lugar do texto de depuração.
- **Seções**:
  - cartões leves com ícone, título, contagem e **um resumo mesmo recolhidas**: o conceito; as 3 maiores perícias; os nomes das proezas; "PD 2 · 4 estresse · 2 consequências"; a primeira linha de extras e descrição;
  - o botão **Editar/Concluir** fica sempre no mesmo lugar (topo direito da seção aberta);
  - em edição, a seção ganha borda de destaque, fundo diferente e o rótulo **"Editando · salva sozinho"**. Em Recursos, o botão se chama **"Configurar"**.
- **Perícias**: agrupadas pelo nível ("+4 Ótimo", "+3 Bom"…), cada uma um **botão com ícone de dado**, em grade de 2 colunas (1 em 320 px). O botão leva para a aba Rolagem com a perícia escolhida e o foco no "Rolar".
- **Recursos**:
  - blocos para Pontos de destino e Recarga;
  - estresse com caixas grandes (34 px) que **ficam vermelhas** quando marcadas;
  - consequências como **linhas de ficha**: valor num círculo, que fica vermelho quando a consequência está preenchida; tipo; e uma linha de texto;
  - no modo Configurar, as caixas viram só o campo de valor, então não dá para marcar por engano.
- **Rolagem**:
  - perícia em destaque, alvo e modificador;
  - uma **linha de fórmula** ("1dF + Lutar +3 + mod +0 vs +2");
  - o botão diz o que vai rolar;
  - resultado com dado e total grandes, o adjetivo da escada, a classificação em selo colorido e o detalhamento em tabela.
- **Rolagens**: um único cartão com **"Sala | Minhas"**, sem cartão dentro de cartão. As linhas têm o dado, quem rolou, a perícia, o alvo, a hora, o total e o resultado. As próprias rolagens têm destaque e "você".
- **Identidade**: tokens de cor (superfícies em 3 níveis, linhas suaves, um acento azul e cores só para os resultados), texto mínimo de 12 px, ícones SVG simples em linha (`src/ui/icons.tsx`) e foco visível em todos os controles.
- **A face em branco do dado** agora aparece como um "0" discreto. O quadrado vazio parecia "sem resultado".

### Bug encontrado e corrigido (da Fase 5)

**Duas edições antes de uma nova renderização perdiam a primeira** (por exemplo, marcar duas caixas de estresse muito rápido). Causa em dois pontos:
- o painel calculava a lista nova a partir da ficha da renderização anterior;
- `useSheets.update` lia uma referência que só era atualizada ao renderizar.

Agora toda edição de lista é uma função do **estado atual**, e a referência é atualizada na hora. Os dois testes de regressão **falham sem a correção** (conferido revertendo cada uma temporariamente) e passam com ela.

### Arquivos

- **Novos**: `src/ui/icons.tsx`, `src/ui/useSheets.test.tsx`
- **Alterados**: `src/App.tsx`, `src/styles.css` (reescrito sobre tokens), `src/ui/CharacterCard.tsx` (agora `SheetHeader` e `SheetPane`), `src/ui/SheetPanel.tsx`, `src/ui/RollCard.tsx` (só a marcação; a lógica é a mesma), `src/ui/RollViews.tsx` (`RollsCard` une sala e pessoal), `src/ui/useSheets.ts` (1 linha, a correção), `src/ui/panel.test.tsx` (+2 testes)
- **Não alterados**: `src/dice/*`, `src/sync/*`, `src/background.ts`, `src/sheet/*`, `src/storage/*` e `public/manifest.json`

### Validação

- `tsc --noEmit`: OK.
- `npm test`: **195/195** (eram 192; +3 de regressão e de comportamento do modo Configurar).
- `npm run build`: OK. O código próprio foi de 56 para 62 kB (21,8 kB comprimido); o CSS, de 9,9 para 19,5 kB.

No navegador, verifiquei:
- **painel compacto**: a 380×640 cabe tudo sem rolagem com as seções recolhidas (antes eram 1.183 px);
- **320 px** sem rolagem horizontal e sem nomes cortados;
- **760×860**: duas colunas;
- **Configurar e Editar**;
- **estados de gravação**: pendente → salvo;
- o fluxo **perícia → aba Rolagem**: o teste chega pré-selecionado e o foco fica no "Rolar";
- o resultado;
- o histórico;
- o menu "⋯";
- o editor completo;
- sem erros no console.

### Limitações

- **A área "Sala" não pôde ser vista localmente**, porque só existe dentro do Owlbear. A marcação dela é a mesma da lista pessoal, que foi verificada.
- O modo expandido continua dependendo de o Owlbear aceitar 760×860 (ainda não testado dentro dele).
- O seletor de ficha usa um `<select>` nativo invisível sobre o nome. A aparência da lista aberta é a do sistema operacional.

## 17. Fase 6 — Dado 3D e notificações em tempo real (2026-11-29) — implementada, **aguardando teste no Owlbear**

### Investigação (antes de alterar qualquer arquivo)

| Pergunta | Resposta | Fonte |
|---|---|---|
| A página de fundo pode desenhar sobre a mesa? | **Não diretamente.** Ela é um "background script" sem área visível | docs/reference/manifest |
| Existe UI fora do painel da extensão? | **Sim:** `OBR.popover.open` mostra "custom UI over the top of the Owlbear Rodeo interface", com `anchorOrigin`/`transformOrigin`, `hidePaper` (sem fundo), `disableClickAway` (não fecha ao clicar fora) e `setWidth/setHeight` | docs/apis/popover + tipos do SDK |
| É compatível na prática? | **Sim, é o padrão da extensão oficial Dice**: a página de fundo dela abre um popover **0×0** no canto inferior direito (`RIGHT/BOTTOM`, `hidePaper`, `disableClickAway`, `marginThreshold: 0`) e só o aumenta quando há algo a mostrar | código de `owlbear-rodeo/dice` (`background.ts`, `PopoverTrays.tsx`) |
| `OBR.notification.show`? | Mostra só texto, sem animação, então não serve para o dado 3D | docs/apis/notification |
| O protocolo já tem tudo? | **Sim:** personagem, jogador, perícia e nível, dado, modificador, total, alvo, diferença e classificação. A cor vem da `party` | `src/sync/protocol.ts` |

### Arquitetura

```
background.ts ──(ao carregar)──► OBR.popover.open(notify.html, 0×0, canto inferior direito, sem fundo)
                                         │
notify.html ── ouve OBR.broadcast ──► valida (parseRollMessage) + limite de frequência + identidade pela party
            ──► fila (ordem, sem duplicatas, sem interromper) ──► cartão com dado 3D ──► revela ──► some
            ──► enquanto mostra: popover 316×168; ocioso: volta a 0×0 (a mesa fica livre)
painel (sua rolagem) ──► 1dF ──► Card Resultado com o mesmo dado 3D ──► revela (cabeçalho e histórico esperam)
```

- **A notificação não depende do painel.** A página `notify.html` ouve o mesmo canal da sala e valida com o **mesmo código** do protocolo, mas **não grava nada**: o histórico continua por conta do `roomSync` (painel e fundo). Não usamos o `onNew` do fundo para notificar: com o painel aberto, quem grava primeiro é o painel, e o fundo veria a rolagem como "já existente". Por isso a notificação se perderia; há um teste para esse caso.
- **Histórico recuperado não vira notificação**: o snapshot nos metadados de quem entra depois é passado, não acontecimento.
- **Rolagens próprias** animam no Card Resultado do painel. O broadcast é REMOTE, então quem rola não recebe a própria notificação no canto.

### Como a animação mantém o resultado correto

- O resultado vem **só** do motor 1dF (quem rola) ou da mensagem validada (quem recebe). `src/dice/face3d.ts` não sorteia nada; um teste falha se `Math.random` ou `crypto` forem usados.
- Mapeamento: **+1 → faces "+" (frente/trás)**, **−1 → faces "−" (direita/esquerda)**, **0 → faces em branco (cima/baixo)**.
- A variação visual (qual das duas faces, número de voltas, deriva, 2 ou 3 quiques) é derivada de um **hash do id da rolagem** (FNV-1a). O mesmo id e o mesmo resultado dão a **mesma animação em todos os clientes**. Não há nenhum envio por quadro.
- A rotação final soma voltas inteiras (múltiplos de 360°) à rotação da face. Isso foi provado de duas formas:
  - por cálculo de matriz, para 3.000 ids;
  - no **`DOMMatrix` real do navegador**, para todas as faces, com e sem as voltas extras.

### Dado 3D

**CSS 3D** de verdade (`perspective` + `transform-style: preserve-3d`), com 6 faces, iluminação por gradiente, sombra interna e sombra no chão. A animação usa a Web Animations API:
1. entrada de cima, com deriva lateral;
2. giro em X, Y e Z, desacelerando;
3. queda;
4. 2 ou 3 quiques com amortecimento;
5. parada na face do resultado.

Não usei WebGL nem dependência nova. Com "Animação do dado" desligada, ou com o sistema pedindo menos movimento, o dado já aparece na face final.

**Bug encontrado na verificação:** `Animation.finished` só é resolvido quando o navegador desenha um quadro. Com o quadro ou a aba ocultos, a notificação ficava presa em "…". Corrigido com um temporizador da mesma duração como alternativa (o que vier primeiro revela, uma vez só), com teste de regressão.

**Sem spoiler no painel:** enquanto o seu dado rola, o cabeçalho ("Última") e as listas continuam mostrando a rolagem anterior. Tudo é atualizado quando o dado para (verificado no navegador).

### Notificação

O cartão tem fundo escuro, 300 px de largura, uma faixa na **cor do jogador** e o dado 3D (44 px). Mostra o **personagem**, o **jogador** (na cor dele), a **perícia e o nível**, o **modificador** e o alvo. **O total e a classificação aparecem só depois que o dado para.** Um brilho discreto marca Sucesso com Estilo e Falha.

- Fica 4 s na tela, ou 1,6 s se houver fila. Um clique dispensa o cartão.
- Um selo "+N" mostra quantas rolagens aguardam.
- A fila exibe uma por vez, na ordem de chegada, sem duplicatas (lembra os últimos 500 ids) e sem interromper a animação em curso.

### Preferências (menu "⋯" → Efeitos)

- **Animação do dado** (padrão: ligada).
- **Sons** (padrão: **desligados**): sons sintetizados com Web Audio (batida a cada quique e um acorde curto na revelação), sem arquivos.
- **Duração**: rápida 1,1 s, normal 1,7 s ou lenta 2,5 s.

As preferências ficam no `localStorage`, por pessoa, e chegam ao quadro da notificação pelo evento `storage`, sem recarregar.

### Arquivos

- **Novos**:
  - `src/dice/face3d.ts`, `src/ui/Die3D.tsx`
  - `src/notify/notifier.ts`, `queue.ts`, `NotifyCard.tsx`, `popover.ts`, `preview.ts` (só no desenvolvimento; **fora do build de produção**, conferido)
  - `src/notify.tsx`, `notify.html`
  - `src/fx/settings.ts`, `src/fx/sound.ts`, `src/ui/useFx.ts`
  - testes `src/dice/face3d.test.ts`, `src/notify/notify.test.ts`, `src/notify/card.test.tsx`
- **Alterados**: `src/background.ts` (abre o popover), `vite.config.ts` (+ entrada `notify`), `src/ui/RollViews.tsx` (dado 3D e revelação no Resultado), `src/App.tsx` (sem spoiler; desbloqueio de áudio), `src/ui/CharacterCard.tsx` (Efeitos no menu), `src/styles.css`
- **Não alterados** (conferido): `src/dice/fate.ts` (1dF), `src/sync/protocol.ts`, `roomSync.ts`, `obrBus.ts`, `roomHistory.ts`, `public/manifest.json`, o modelo da ficha

### Testes — `npm test`: 226/226 (eram 195)

| Arquivo | Cobre |
|---|---|
| `src/dice/face3d.test.ts` (10) | 2 faces de cada valor; cada rotação mostra a sua face; **−1/0/+1 → face certa em 1.000 ids cada**, com voltas extras; recusa valores fora do 1dF; **determinismo entre clientes**; nenhuma fonte aleatória; variação entre ids |
| `src/notify/notify.test.ts` (13) | **Fila**: ordem, não interrompe, duplicatas, `done` atrasado, memória limitada. **Ouvinte**: identidade e cor pela party; 6 mensagens inválidas, adulteradas ou de versão desconhecida ignoradas; limite de frequência; snapshot não notifica; **painel fechado** (não depende do painel); **painel aberto** (o histórico grava e a notificação acontece mesmo assim); várias rolagens com reentregas; **mensagem v1 da Fase 4 aceita** |
| `src/notify/card.test.tsx` (8) | Rótulo e rotação final para −1/0/+1; animação desligada; **regressão do `finished` que nunca resolve**; resultado só depois do dado; tempo de exibição normal e com fila; cor do jogador e contador "+N" |

`tsc --noEmit`: OK. `npm run build`: OK. Entraram `notify.html` e o bundle `notify` (3,7 kB); o código principal tem 49,7 kB.

**No navegador local:**
- prévia da notificação: 3 rolagens em fila (+1 → **+6 Sucesso com Estilo**; 0 → **+2 Empate**; −1 → **+0 Falha**), cada uma revelada depois do dado, na ordem, com o "+N", e depois some;
- dado 3D em pleno giro, com três faces em perspectiva;
- rolagem própria no painel: "…/rolando" sem classificação durante a animação, revelação depois, cabeçalho e lista sem spoiler;
- menu Efeitos;
- sem erros no console.

### Limitações e testes manuais necessários (duas sessões no Owlbear)

1. **Recarregue a sala** com o servidor rodando. A página de fundo abre o popover de notificação.
2. **Sessão A** rola → **B** vê no canto inferior direito o dado 3D cair e quicar e, depois, o resultado: (a) com o painel de B **fechado**; (b) com ele **aberto**.
3. A rola 3 vezes seguidas → B vê as 3, em ordem, com "+N".
4. **Confirmar que a mesa continua clicável** fora do cartão enquanto ele aparece e **em todo o canto** quando não há notificação (o popover volta a 0×0). Esse é o comportamento da extensão Dice, mas não foi verificado dentro do Owlbear com a nossa extensão.
5. Conferir se o canto não cobre controles do Owlbear naquela posição. Se cobrir, dá para ajustar a margem ou o tamanho.
6. **Sons**: no painel tocam depois do clique em "Rolar" (há gesto do usuário). **No quadro de notificação, o navegador pode bloquear o áudio** porque ninguém clica nele. Nesse caso a notificação aparece em silêncio (o código não força nada). Teste com "Sons" ligado.
7. Duas extensões de dados abertas (Dice e FATE Roller) ocupam o mesmo canto, e as notificações podem se sobrepor. Vale verificar se a mesa usar as duas.

## 18. Fase 6.1 — Correções de sincronização e design (2026-11-29) — implementada, **aguardando teste em duas sessões do Owlbear**

Quatro problemas relatados no teste real. Para cada um: o que foi **medido ou provado**, a correção e o que ainda depende do Owlbear.

### 1. Atraso (~5 s) para os outros jogadores verem a rolagem

**Medição** (marcações temporárias de tempo em cada etapa, já removidas):

| Etapa | Medido | Conclusão |
|---|---|---|
| Recebimento → redimensionar popover → início da animação (página de notificação; também num iframe **0×0 de outra origem**, que cresce sob pedido, como no Owlbear) | **1–4 ms** | Não é aqui |
| Rolagem → envio do broadcast (`roomSync.publish`), IndexedDB real, histórico de 200 rolagens na sala e 1.500 em outras | **19 ms** sem mudanças na party; **147 ms** com 10; **512 ms** com 40 | **Causa** |

**Causa comprovada:** `publish` só enviava o broadcast **depois** de (a) `getSelf()` (4 idas e voltas ao Owlbear) e (b) gravar no IndexedDB, por uma **fila serializada**. Essa fila recebia uma ingestão completa (reler e podar todo o histórico) a **cada `party.onChange`**, mesmo sem nada novo. A doc do Owlbear diz que o evento dispara quando qualquer jogador "joins, leaves or changes", inclusive com metadados escritos por **outras extensões** (a Dice escreve durante o lançamento). São cerca de 12 ms por mudança; algumas centenas acumuladas dão segundos antes de o broadcast sair.

**Correção** (em `src/sync/roomSync.ts`):
- o broadcast é enviado **primeiro**, com a identidade já guardada no `start`; gravação e snapshot vêm **depois**. O formato da mensagem não muda (há teste);
- um conjunto em memória de ids já conhecidos: mudanças da party **sem rolagens novas não geram trabalho nenhum** no IndexedDB.

**Depois**: **0 ms** de `publish` até o broadcast, sem mudanças na party, com 10, 40 e 400 mudanças, e também com o armazenamento ocupado por 40 rolagens novas.

**Endurecimento no recebimento** (sem ajustar nenhum temporizador):
- o popover cresce **de forma síncrona** quando a fila passa a mostrar algo, e não num `useEffect`. A fonte do Preact (`hooks/src/index.js`) confirma que o `useEffect` só roda depois de um `requestAnimationFrame` ou de **dois `setTimeout` encadeados**, e num quadro 0×0 ou oculto os temporizadores são limitados: medi 2 quadros em 2,4 s, e um `setTimeout` de 1.500 ms levou 2.379 ms;
- a animação do dado e a inscrição no canal começam em `useLayoutEffect`.

**Ainda falta medir no Owlbear real.** O atraso de rede do broadcast do Owlbear não pôde ser medido aqui. Para medir: no console do quadro de notificação de quem recebe, rode `localStorage.setItem("fate-roller.debug", "1")` e recarregue a sala. Cada rolagem passa a registrar "recebida N ms após ser feita". As duas sessões no mesmo PC compartilham o relógio, então o número é real. O padrão é desligado.

### 2. Dado 3D sumindo em −1 e 0 (para quem recebe)

**O que foi provado** (motor do navegador; `DOMMatrix` e teste de colisão com `elementsFromPoint`):
- com a animação levada até o fim, **+1 → "plus"**, **0 → "blank"** e **−1 → "minus"** ficam voltadas para quem olha e são as faces desenhadas. **O mapeamento e as rotações finais estão corretos**;
- **causa comprovada de dado invisível**: se a revelação acontecesse antes de a animação avançar (quadro oculto ou 0×0, como o de quem recebe), o dado ficava no 1º quadro-chave, que tem `opacity: 0`, e o resultado aparecia ao lado de um dado invisível;
- **risco de especificação compatível com o sintoma, mas não reproduzido no Chromium**: a animação aplicava `opacity` em `.die3d-pos`, que tinha `transform-style: preserve-3d`. Pela especificação do CSS, `opacity` < 1 **força o achatamento** desse contexto 3D. Achatado, cada face é avaliada só pela própria rotação: a face "+" (frente, sem rotação) continua visível, e as faces "−" (laterais) e "0" (topo e base) ficam de lado ou de costas e são escondidas por `backface-visibility: hidden`. É exatamente "+1 aparece, −1 e 0 somem". O Chromium tolera esse caso (testado com opacity 0,5); outro motor (Firefox ou Safari) ou outro caminho de GPU pode não tolerar.

**Correção**:
- cadeia 3D canônica: `.die3d-pos` (**plano**: `perspective`, deslocamento e fade) → `.die3d-cube` (`preserve-3d`, rotação) → faces. Nenhuma propriedade que força achatamento fica num elemento `preserve-3d`;
- no temporizador de segurança, as animações são **concluídas** (`finish()`) antes de revelar, então o dado sempre aparece na face final.

**Verificado** congelando a animação a cada 5% (de 10% a 100%): para −1, 0 e +1 há sempre uma face desenhada no centro do cubo, e a face final é a correta. Vale no cartão de notificação e no painel.

### 3. Cartão grande demais

- **De 300×76 para 248×60 px** (popover de 316×168 para **258×124**; continua **0×0** quando vazio).
- Dado de 44 para **32 px**, queda menor, espaçamentos e textos reduzidos, sombra mais discreta.
- O primeiro corte (232 px) truncava "Ailin…" e "vs …", porque "Sucesso com Estilo" disputava a largura. A classificação ganhou **linha própria** e o cartão ficou com 248 px: **nenhum texto cortado** nas três rolagens de exemplo (verificado com margem para cortes de subpixel).
- Mantidos: personagem, jogador, perícia e nível, modificador, alvo, dado, total e classificação.

### 4. Cor de destaque do jogador

- A cor vem **sempre da identidade oficial do Owlbear**: `party` pelo `connectionId` para quem recebe, `OBR.player.getColor` para a própria rolagem. Nunca vem da mensagem.
- Validada por `safeColor` (só hex ou rgb/rgba; qualquer outra coisa → destaque neutro), porque vai para uma variável CSS em linha.
- Aplicada só como **destaque**: faixa lateral de 2 px, nome do jogador (clareado, para dar contraste), **borda fina do dado**, borda do contador "+N" e um brilho fino na revelação. O fundo continua escuro. As cores de Falha, Empate e Sucesso continuam semânticas, e os símbolos do dado ficam claros e neutros, para que "+" e "−" não se confundam com a cor do jogador.
- **Sem vazamento**: a variável fica na árvore de cada cartão, e cada rolagem monta o seu (chave = id). Uma notificação sem cor válida usa o neutro, mesmo vindo depois de uma colorida.

### Arquivos

- **Alterados**: `src/sync/roomSync.ts` (envio primeiro, ids conhecidos), `src/ui/Die3D.tsx` (`useLayoutEffect`, `finish()` no temporizador), `src/styles.css` (cadeia 3D, cartão compacto, destaque), `src/notify/NotifyCard.tsx` (layout compacto, destaque), `src/notify/popover.ts` (tamanho e `popoverSize`), `src/notify.tsx` (só inicialização; redimensionamento síncrono; diagnóstico opcional), `src/ui/RollViews.tsx` e `src/App.tsx` (destaque na própria rolagem), testes `src/notify/card.test.tsx` (mock com `finish()`, novo seletor)
- **Novos**: `src/notify/Overlay.tsx` (componente extraído para ser testável), `src/notify/color.ts`, `src/notify/fix61.test.tsx`
- **Não alterados**: `src/dice/fate.ts`, `src/sync/protocol.ts`, `obrBus.ts`, `roomHistory.ts`, `public/manifest.json`, fichas

### Testes — `npm test`: 252/252 (eram 226)

`src/notify/fix61.test.tsx` (26):
- animação iniciada já na montagem; nenhuma `opacity` em elemento `preserve-3d` (inclusive no CSS); `finish()` no temporizador;
- −1, 0 e +1: sempre há uma face voltada para quem olha durante o giro, e a face final é a certa;
- popover 0×0 quando vazio e compacto quando mostra;
- **redimensionamento síncrono** ao receber e volta a 0×0 ao esvaziar;
- **ordem** e **cor de cada remetente sem vazamento** (vermelho → verde → sem cor);
- 5 cores aceitas e 9 recusadas (inclusive injeção de CSS);
- **broadcast antes de qualquer gravação**, mesmo com 30 rolagens novas na fila;
- **mudanças repetidas da party sem novidades não gravam nada**;
- formato da mensagem idêntico ao da Fase 4.

**Os 4 testes-chave falham com o código antigo** (conferido revertendo cada correção temporariamente) e passam com a correção. Os testes de painel aberto e fechado da Fase 6 continuam passando.

`tsc --noEmit`: OK. `npm run build`: OK (`notify` com 4,0 kB, sem a prévia).

### O que falta no Owlbear (duas sessões)

1. Ative o diagnóstico (acima) na sessão que recebe e role na outra: anote os "N ms". **Espera-se dezenas a poucas centenas de ms**; se der segundos, o atraso está fora do nosso código (transporte do Owlbear) e o número vai mostrar isso.
2. Role −1, 0 e +1 várias vezes: o dado precisa **aparecer o tempo todo e parar na face certa**, com o painel de quem recebe aberto e fechado. Se possível, teste em mais de um navegador (Chrome/Edge e Firefox), já que o risco de achatamento depende do motor.
3. Duas ou três pessoas com cores diferentes rolando seguidas: cada cartão na cor de quem rolou.
4. Confirme que o cartão compacto não cobre controles importantes e que a mesa continua clicável fora dele.

### 18.1 Ajuste visual da notificação (2026-11-30)

Problema relatado (com imagem): cartão pequeno demais dentro de uma moldura escura maior, com uma faixa vazia acima dele.

**Por que existia o espaço vazio, e qual elemento o causava:**
- O **popover** tinha um tamanho **fixo**, `NOTIFY_SIZE = 258×124` (`src/notify/popover.ts`), enviado a `OBR.popover.setWidth/setHeight`. O cartão tinha só **248×60**.
- Os **64 px** de cima foram reservados **de propósito** para o dado "cair" de cima do cartão (`throwHeight: 56`). A eles somavam-se a margem de `.overlay { padding: 0 6px 6px 0 }` e o espaço da sombra externa.
- A moldura da imagem mede justamente a área inteira do popover. O nosso documento é transparente (verificado numa página de teste com fundo claro), então o escuro vem do popover do Owlbear ou da tela de fundo opaca do iframe. Por isso a correção é o popover **nunca ser maior que o cartão**.

**Correção:**
- **O popover acompanha o cartão medido**: o `Overlay` mede `.toast` (`getBoundingClientRect` + `ResizeObserver`) e envia exatamente esse tamanho (`fitSize`, arredondado para cima), sem constante, margem ou faixa reservada. Volta a **0×0** na hora em que a fila esvazia, e não reenvia tamanhos iguais (sem tremido entre notificações).
- **O dado cai dentro do próprio cartão**: modo `throw="toward"`, em que o dado "cai em direção à mesa" (começa 1,5× maior e assenta com quiques), usando a propriedade CSS `scale` no elemento plano. Rotações, faces, mapeamento e revelação não mudaram. O painel continua com a queda "de cima" (`throw="above"`), porque tem espaço.
- **Bug encontrado ao medir**: enquanto o popover ainda é 0×0, o cartão (item flex) **encolhia** para o tamanho mínimo do conteúdo (292 em vez de 324), e o popover cresceria para esse tamanho. Corrigido com `flex: none`, com teste que falha sem a correção.
- Sem margens nem sombra externa (tudo fora do cartão exigiria área de popover). O contador "+N" passou para dentro do cartão.

**Dimensões finais:** cartão **324×84 px** (padding 12/16, dado de **46 px**; nome 15 px, jogador 12 px, perícia 12,5 px, classificação 12,5 px em linha própria, total **28 px**). Popover = **324×84** enquanto mostra e **0×0** vazio. Antes eram 248×60 num popover de 258×124.

**Verificação no navegador:**
- **Página de teste emulando o Owlbear** (iframe de outra origem, começando em 0×0 e redimensionado para o que a notificação pede): a sequência pedida foi **324×84 → 0×0** para 3 notificações seguidas, e o iframe voltou de fato a 0×0.
- **Notificação aberta exatamente em 324×84** (o mesmo enquadramento do popover):
  - o cartão ocupa o quadro inteiro, com **0 px vazio acima**;
  - no meio da queda o dado fica dentro do cartão;
  - −1 "minus", 0 "blank" e +1 "plus" desenhados, cada um com a cor do seu jogador;
  - **nenhum texto cortado** nas três;
  - sem erros no console.
- A imagem de referência foi recebida durante o trabalho e confirmou o diagnóstico.

**Arquivos:**
- `src/notify/popover.ts` (`fitSize` e `EMPTY_SIZE` no lugar do tamanho fixo)
- `src/notify/Overlay.tsx` (medição e redimensionamento)
- `src/notify.tsx` (redimensionamento pelo tamanho; na prévia de desenvolvimento, o tamanho é enviado à página hospedeira — **fora do build de produção**, conferido)
- `src/ui/Die3D.tsx` (opção `throw`)
- `src/notify/NotifyCard.tsx` (dado 46 px, `throw="toward"`)
- `src/styles.css` (cartão 324×84, `flex: none`, sem padding nem sombra externa, "+N" interno)
- `src/notify/fix61.test.tsx` (testes de tamanho reescritos para o novo comportamento, mais 2 novos)

**Testes:** `npm test` **254/254**, `tsc` OK, `npm run build` OK.

**Ajuste a pedido do usuário (2026-11-30):** o cartão foi aumentado para **400×110 px** (dado de **64 px**; nome 18 px, jogador 14 px, perícia e classificação 15 px, total **40 px**), sem texto cortado nas três rolagens de exemplo. O canto foi afastado com **`marginThreshold: 40`** no popover (opção oficial: "how close the popover is allowed to get to the document borders"), que move o próprio popover **sem criar área vazia em volta do cartão**. Vale ao recarregar a sala, porque o popover é aberto pela página de fundo.

**No Owlbear, falta conferir:** que a moldura escura sumiu (o popover tem o tamanho do cartão), que o afastamento de 40 px do canto ficou bom, que o cartão maior não cobre controles importantes e que os cantos arredondados combinam com o recorte do popover do Owlbear.

## 19. Pendências e riscos conhecidos

Limitações técnicas da Fase 4 (aceitas, detalhadas na seção 14):
- Quem entra depois recupera só as **10 rolagens recentes de cada jogador que ainda está na sala**.
- As rolagens de **jogadores que já saíram** não são recuperáveis por quem entra depois.
- O **horário** é o do relógio do computador de quem rolou.
- O **limite de tamanho dos metadados de jogador** não é documentado pelo Owlbear; o snapshot usa cerca de 4 kB.

Outras:
- Limites de tamanho de metadados e broadcast: **resolvido** (seção 13): broadcast 16 KB; sala 16 kB; jogador sem limite documentado.
- Conferir no Cloudflare, depois da primeira publicação, se o worker `.mjs` do pdf.js é servido como JavaScript (seção 10).
- Publicação na loja oficial exige PR no repositório `owlbear-rodeo/extensions` (ainda não planejada).
- **Fase 5**: testes manuais no Owlbear pendentes (seção 15).
- **Redesign**: conferir dentro do Owlbear a área "Sala" e o modo expandido (seção 16).
- **Fase 6**: teste com duas sessões no Owlbear (seção 17), principalmente se a mesa continua clicável e se o som funciona no quadro de notificação.
- **Fase 6.1**: medir a latência real com o diagnóstico opcional e confirmar o dado visível em −1, 0 e +1 em duas sessões (seção 18).
- **Fase 7**: teste com **duas sessões reais** no Owlbear (mestre + jogador) do compartilhamento, da edição pelo mestre e do conflito (seção 20). **Não concluída até esse teste.**

## 20. Fase 7 — Personagens e fichas da campanha (2026-11-29) — implementada, **aguardando teste em duas sessões do Owlbear**

### Decisões (respondidas pelo usuário)
- **Privacidade: criptografia de ponta a ponta.** O Owlbear não tem canal privado (todo broadcast e todo metadado de jogador chega a todos). Cada navegador tem um par de chaves **ECDH P-256** (WebCrypto, chave privada **não exportável**, guardada no IndexedDB); a chave **pública** fica no metadado do próprio jogador (`com.fate-roller/pubkey`). O conteúdo vai cifrado com **AES-GCM-256** para cada destinatário, com contexto autenticado (tipo, ficha, revisão, destinatário): uma mensagem copiada para outra ficha ou outra pessoa não abre. Na sala só circulam ids e revisões.
- **Compartilhamento por ficha, ligado** em fichas novas/importadas ("Compartilhar com o mestre" no menu ⋯). **Fichas anteriores à Fase 7 ficam desligadas** (não expor nada sem o jogador escolher). A ficha só é compartilhada **na sala em que foi criada ou em que o compartilhamento foi ligado** (`roomId`); NPCs nunca são enviados.
- **Edição do mestre com o jogador offline**: fica guardada no navegador do mestre e é entregue quando os dois estiverem na sala.
- **Vários mestres**: todos iguais; cada um recebe sua cópia cifrada.

### Arquitetura
- `src/share/crypto.ts` (chaves, `seal`/`open`), `protocol.ts` (canal `com.fate-roller/sheets`, mensagens `share`/`manifest`/`unshare`/`resync`/`edit`/`edit-result`, validação, limite de 15 000 caracteres, só **campos de conteúdo** podem viajar ou ser alterados pelo mestre — nunca dono, autor, id ou revisão).
- `src/share/sheetSync.ts`: motor único por navegador, roda na **página de fundo**; o painel conversa com ele por `BroadcastChannel` (`src/share/bridge.ts`, só neste navegador). Independente do SDK (`obrSheetBus.ts` é a ligação real).
- **Dono → mestres**: ficha completa ao compartilhar/ao mestre entrar, depois **patches só com os campos alterados**, com a revisão de base. Mestre que perdeu um patch pede de novo (`resync`). O **manifesto** remove do mestre as fichas excluídas/descompartilhadas enquanto ele estava fora.
- **Mestre → dono**: o mestre edita a sua cópia; só os campos que ele mudou ficam pendentes (`fields`) e são enviados cifrados com a revisão do dono em que se basearam. O dono é o **único que grava** a ficha: aplica só se a revisão bate (e se quem pediu é **mestre segundo o Owlbear**), marca `lastEditor` = mestre e responde. Se a ficha do dono mudou antes, responde **conflito**: nada é sobrescrito; o mestre vê "Descartar as minhas" ou "Reenviar sobre a versão atual". Um pedido sem resposta é reenviado após 10 s com o **mesmo id** (aplicado uma vez só). Uma edição por vez; o resto espera a resposta (sem laços de sincronização).
- **Identidade**: remetente e papel vêm do `party` pelo `connectionId`; mensagens de quem não está na sala ou de "mestre" que não é mestre são recusadas. Cópias do mestre ficam sob a chave `sala/dono/ficha` (um jogador não consegue sobrescrever a ficha de outro reutilizando o id). Limite de 60 mensagens/10 s por conexão.
- **Armazenamento** (IndexedDB v5): `shared` (cópias do mestre, por sala) e `campaign` (categorias por sala). Campos novos da ficha (`kind`, `shareWithGm`, `owner`, `author`, `lastEditor`, `roomId`, `lastEditId`) têm padrões seguros ao ler fichas e backups antigos; o formato JSON continua compatível (v1 e v2 aceitos).

### Interface
- **Seletor no cabeçalho** ("Ailin Ravel ▾"): minhas fichas (ativa destacada; marcas "compartilhada", "mestre editou", "NPC"), criar/importar PDF/JSON. Para o **mestre**: "Campanha desta sala" com categorias recolhíveis — **Jogadores**, **NPCs**, **Grupos de NPCs** (padrão, podem ser renomeadas e reordenadas, não excluídas) e categorias próprias com **um nível de grupos**; criar, renomear, mover para cima/baixo, excluir (nenhuma ficha é excluída: os itens voltam para a categoria de cima ou a padrão) e mover cada ficha/NPC de categoria.
- Mestre abre a ficha de um jogador e edita no mesmo painel; aviso "Ficha de Ana… aguardando confirmação". Jogador vê "Modificada pelo mestre X em …" até editar de novo. Rodapé da ficha: criada por, dono, última alteração e por quem.
- **NPCs** usam o mesmo modelo de ficha (Novo NPC → editor completo). Rolar com o NPC ativo: o personagem da rolagem é o NPC; quem rolou continua sendo o mestre (identidade do Owlbear). Rolagens não levam dado nenhum da ficha além do nome e da perícia (como antes).

### Permissões
| Ação | Jogador | Mestre |
|---|---|---|
| Criar/importar/editar/excluir/exportar as próprias fichas | ✔ | ✔ |
| Ver/editar fichas compartilhadas de jogadores desta sala | ✖ | ✔ (pedido ao dono, que aplica) |
| Criar NPCs e gerenciar categorias | ✖ | ✔ |
| Excluir a ficha de um jogador | ✖ | ✖ (só o dono) |
Na rede, o motor confere de novo em cada mensagem (papel pelo Owlbear).

### Testes (novos)
- `src/share/sheetSync.test.ts` (15): vários navegadores simulados — cifrado na rede, nada de ficha privada/de outra sala/NPC, patches, mestre que chega depois, manifesto, edição do mestre convergindo, **conflito sem sobrescrita**, **entrega offline**, reenvio idempotente, **mestre falso recusado**, campos proibidos/inválidos recusados, contexto da cifra, salas isoladas e dois mestres, resync de patch perdido, mensagens malformadas.
- `src/share/campaign.test.ts` (5): categorias, grupos, exclusão sem perder fichas, persistência por sala, permissões.
- `src/ui/picker.test.tsx` (4): seletor do jogador e do mestre, mover, recolher, dono/autor/sala.
- Total: `npm test` **278/278**, `tsc` OK, `npm run build` OK. Seletor conferido no navegador fora do Owlbear (sem erros no console).

### Limitações conhecidas
- Edições do mestre valem por **campo inteiro** (ex.: a lista de perícias); conflito é detectado, não mesclado.
- "Excluir" uma ficha de jogador no mestre não existe; a cópia some quando o jogador descompartilha/exclui.
- Uma ficha pessoal pertence a **uma sala** para compartilhamento; ligar o compartilhamento em outra sala a move para essa sala.
- Trocar de navegador gera **outra chave**: o mestre passa a usar a nova chave automaticamente (lida do metadado), mas edições pendentes cifradas para a chave antiga são recifradas no reenvio.

### Falta (obrigatório antes de concluir)
Teste com **duas sessões reais** (mestre e jogador, de preferência em navegadores diferentes): compartilhar, editar dos dois lados, conflito, jogador offline e reentrada, desligar o compartilhamento, NPCs e rolagem com NPC.

### 20.1 Correção: categorizar fichas compartilhadas (2026-11-29)
- **Causa:** era a **interface**, não o modelo nem a gravação. A categoria de uma ficha compartilhada já era gravada (`placement` por sala, chave da cópia `sala/dono/ficha`, a mesma dos NPCs), mas o controle de mover era um `<select>` de 26 px, transparente e sem texto, que aparecia só como uma setinha "⌄", parecida com a de expandir. Além disso, as fichas do **próprio mestre** nesta sala ficavam fora das categorias.
- **Correção:** botão de mover visível (ícone de pasta com borda, título "Mover para outra categoria", com o seletor nativo por cima, então teclado e toque funcionam). Para o mestre, **todas** as fichas desta sala (compartilhadas por jogadores, NPCs e as próprias, com a marca "sua") usam o mesmo mecanismo de categorias; "Minhas fichas" mostra o resto. Não foi criado um segundo sistema de categorias, e criptografia, protocolo e permissões não mudaram.
- **Garantias:** mover uma ficha não muda o dono, o conteúdo nem a ficha do jogador. A organização fica só no navegador do mestre e não vai à rede (teste confere que nenhuma mensagem é enviada). A chave da cópia não muda com atualizações nem com reconexões, então a categoria continua.
- **Testes novos:** mover para categoria personalizada e entre categorias (`picker.test.tsx`); fichas do próprio mestre nas categorias; persistência ao reabrir o painel (`useCampaign.test.tsx`); atualização do jogador e reconexão do mestre sem perder a categoria, com o dono e a ficha do jogador intactos (`sheetSync.test.ts`). `npm test` **283/283**, `tsc` OK, build OK. Conferido no navegador com dados simulados de mestre: "Ailin Ravel (de Ana)" foi de Jogadores para Antagonistas.

### 20.2 Correção: fichas próprias do mestre (2026-11-29)
- **Causa exata:** a correção 20.1 fazia `CharacterPicker.tsx` tratar **toda** ficha do mestre com `roomId` desta sala como item da campanha. Uma ficha importada pelo mestre dentro de uma sala recebe esse `roomId` (`stamp`) e é `kind: "pc"`, e `categoryOf` põe por padrão toda `pc` sem categoria em **Jogadores**. A identificação do dono estava certa (ficha local = do mestre; cópia = do jogador, com `ownerId`). Errada estava só a regra de classificação inicial.
- **Correção:** as fichas próprias do mestre ficam em **Minhas fichas** por padrão e só entram numa categoria da campanha quando o mestre as **coloca à mão** (`isPlaced`). "Jogadores" continua sendo o padrão só das fichas **recebidas** de jogadores, e NPCs continuam em "NPCs". As fichas próprias desta sala ganharam o botão de mover em "Minhas fichas", e na campanha aparecem com a marca "sua" (nunca "de <jogador>"), com a opção "Minhas fichas" para voltar (`unplace`). Se a categoria for apagada, a ficha volta para "Minhas fichas". As categorias já escolhidas são preservadas (o `placement` existente não muda). Criptografia, permissões, protocolo e motor de dados não foram alterados.
- **Arquivos:** `src/ui/CharacterPicker.tsx`, `src/share/campaign.ts` (`isPlaced`), `src/ui/useCampaign.ts` (`unplace`), testes em `src/ui/picker.test.tsx` e `src/ui/useCampaign.test.tsx`.
- **Testes:** `npm test` **285/285**, `tsc` OK, build OK.

### 20.3 Exclusão de fichas (2026-11-29)
- **Onde:** lixeira em cada linha do seletor de personagens (ao lado do botão de mover), discreta até passar o mouse. "Excluir ficha" no menu ⋯ usa a mesma confirmação.
- **Confirmação:** diálogo do próprio painel, "Excluir a ficha <nome>?", com **Cancelar** (com o foco, então Enter ou Esc não excluem) e **Excluir**. Substitui o `confirm()` do navegador.
- **Fichas próprias (jogador e mestre) e NPCs:** apagadas do IndexedDB (`sheets`), com o seletor atualizado na hora. Excluir outra ficha mantém a ativa. A categoria da ficha na campanha é limpa, e o **histórico de rolagens é mantido**. Se a ficha estava compartilhada, o motor só envia o aviso de "deixou de compartilhar" ao(s) mestre(s): um id, sem conteúdo. Nada mais é transmitido.
- **Ficha compartilhada por jogador (mestre):** não existe exclusão definitiva. A lixeira faz **"Remover da minha organização"**, que guarda a chave numa lista `hidden` da campanha (por sala, só no navegador do mestre) e limpa a categoria. A ficha continua do jogador, nada é enviado e ela não volta ao reabrir nem quando o jogador atualiza. "Mostrar N fichas removidas da organização" desfaz.
- **Arquivos:** `src/ui/ConfirmDialog.tsx` (novo), `src/ui/CharacterPicker.tsx`, `src/ui/icons.tsx` (lixeira), `src/App.tsx`, `src/ui/useSheets.ts` (`remove` sem `confirm`, mantém a ativa), `src/ui/useCampaign.ts` (`hide`/`restoreHidden`, `hiddenCount`; sai `forget`), `src/share/campaign.ts` (`hidden`, `hideItem`, `unhideAll`; campanhas antigas leem `hidden: []`), `src/styles.css`, testes `src/ui/delete.test.tsx` (novo) e `src/ui/picker.test.tsx`.
- **Testes:** `npm test` **293/293**, `tsc` OK, build OK. No navegador (fora do Owlbear): lixeira visível, diálogo com o nome, "Cancelar" não excluiu, sem erros no console.
- **Limitações:** a exclusão é definitiva (sem lixeira de recuperação; o JSON é o backup). Excluir um NPC limpa só a categoria da sala atual (NPCs pertencem a uma sala). A cópia de uma ficha removida da organização continua guardada no navegador do mestre (escondida), para poder ser mostrada de novo.

## 21. Redesign visual: identidade e consistência (2026-11-29)

**Problemas encontrados no navegador:** categorias com o mesmo peso visual das fichas (12 px, cinza, menores que os nomes das fichas); cores apagadas (azul pastel único para tudo); textos de 10,5–11 px; superfícies sem borda que se confundiam com o fundo; as abas Ficha/Rolagem sumiam ao rolar a página; cores fixas espalhadas pelo CSS fora dos tokens.

**Direção:**
- **Paleta (tokens em `:root`):** fundo de tinta azulada `#0d0e14`, quatro níveis de superfície e duas linhas.
  - Destaque principal **violeta arcano** `#9d8dff` (forte `#b6aaff`).
  - **Dourado** `#f7bf52` para pontos de destino e empates.
  - **Verde** `#45d483` / **coral** `#ff6b7e` para as faces "+"/"−" do dado e para os resultados.
  - Todas as cores fixas do CSS passaram a usar tokens.
- **Tipografia:** só fontes do sistema, sem download — Segoe UI Variable Display/Text (Windows), SF Pro (macOS), Roboto.
  - Títulos (nome do personagem, seções, categorias, totais) na versão "Display" e em negrito.
  - Mínimo de 11,5 px.
  - Rótulos em versalete com espaçamento maior.
- **Hierarquia do seletor:**
  - Rótulo de seção ("MINHAS FICHAS", "CAMPANHA DESTA SALA") → **categoria em 15 px, negrito, cor de texto principal, seta violeta e contador** → grupo em 13,5 px → fichas em 13,5 px e peso normal.
  - As fichas ficam recuadas, sob uma linha-guia.
  - A ativa tem barra violeta.
  - Mover em violeta ao passar o mouse; excluir em coral.
- **Componentes:**
  - **Cabeçalho e abas fixos juntos** (`.app-top`), com um leve brilho violeta.
  - Superfícies com borda sutil.
  - Botão principal com degradê e sombra.
  - Menus, seletor e diálogo com a mesma sombra (`--shadow-pop`) e animação de entrada.
  - Diálogo de exclusão com borda superior coral.
  - Dado 2D: verde/coral com fundo suave.
  - Histórico: "minhas" rolagens com barra violeta.
  - Resultados: "Sucesso com Estilo" em violeta com contorno.
  - Estresse marcado com halo.
  - Dado 3D: faces mais escuras, "+" e "−" com brilho verde/coral.
  - Notificação com um leve tom da cor do jogador.
  - As funções, os tamanhos da notificação (400×110) e o encadeamento 3D não mudaram.
- **Ícone (`public/icon.svg`):** original.
  - Pesquisa: a licença oficial ([Fate SRD — Official Licensing](https://fate-srd.com/official-licensing-fate)) permite o selo "Powered by Fate" **sem alterações** (nem cor, sem autorização; nem forma, nem recorte) e **com aviso de marca**. Os logotipos Fate/Fate Core exigem conversa com a Evil Hat ([guia CC-BY](https://fate-srd.com/official-licensing-fate/cc)).
  - Um selo retangular não funciona como ícone de 24 px e não pode ser recortado, por isso não foi usado.
  - Novo desenho: **dois dados Fate**, o da frente com "+" e o de trás com "−", em traço branco como o ícone anterior (combina com a barra do Owlbear).
  - Conferido de 16 a 96 px.
  - O manifest já apontava para `/icon.svg` (ícone da extensão e da ação), então não precisou mudar.

**Arquivos:** `src/styles.css`, `src/App.tsx` (envoltório `.app-top`), `public/icon.svg`.

**Verificação:**
- No navegador:
  - Painel compacto 380×640: Ficha, Rolagem, Recursos, histórico, abas fixas ao rolar.
  - Painel expandido 760×860.
  - Seletor do mestre com categorias, grupos, removidas e ações (página de prévia temporária, já apagada).
  - Notificação 3D.
  - Sem texto cortado.
- `npm test` **293/293**, `tsc` OK, build OK.

**No Owlbear, falta conferir:** o ícone na barra e na lista de extensões; as fontes no computador de outros jogadores (macOS/Linux usam SF Pro/Roboto).

### 21.1 Fonte Manrope (2026-11-29)
- **Origem:** arquivos oficiais do Google Fonts.
  - CSS da API `fonts.googleapis.com/css2?family=Manrope:wght@400..800`, de onde vieram os WOFF2 em `fonts.gstatic.com/s/manrope/v23/`.
  - Licença `OFL.txt` do repositório oficial `google/fonts` (`ofl/manrope`).
  - Manrope: © 2018 The Manrope Project Authors, **SIL Open Font License 1.1**, que permite incluir os arquivos na extensão.
- **Arquivos:**
  - `public/fonts/manrope-latin.woff2` (24,5 KB): ASCII, acentos do português, "−" U+2212.
  - `public/fonts/manrope-latin-ext.woff2` (15,2 KB).
  - `public/fonts/OFL-Manrope.txt`.
  - É uma fonte **variável**: um arquivo cobre os pesos 400 a 800, então 400/500/600/650/700/750/800 são todos reais, sem negrito sintético.
- **CSS:**
  - `@font-face` com caminhos locais (`/fonts/...`) e `unicode-range`; o latin-ext só é baixado se aparecer um caractere dele.
  - `--font` = `"Manrope", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", sans-serif` (as fontes do sistema ficam como reserva).
  - `--font-display` = `var(--font)`.
  - Tamanhos e hierarquia não mudaram.
- **Sem rede externa:** no navegador, a única requisição de fonte foi `localhost:5173/fonts/manrope-latin.woff2`, e nenhum recurso de outro domínio apareceu (painel e notificação). O build copia `public/fonts` para `dist/fonts`, e o CSS gerado aponta para `/fonts/...`. Nenhuma referência a `googleapis`/`gstatic` no `dist`.
- **Conferido:** painel compacto (Ficha e Rolagem, histórico), painel expandido, seletor do mestre com categorias, grupos e acentos ("Guarda Ação"), notificação 3D; `document.fonts.check` confirma Manrope para "ção −+". `npm test` **293/293**, `tsc` OK, build OK.

## 22. Sonorização dos dados (2026-11-29)

**Como era:** tudo sintetizado (um "toc" triangular por quique e dois tons no resultado). Tocava no quadro que mostrava a animação: o painel para a rolagem do próprio jogador e o quadro de notificação para as dos outros. O quadro de notificação quase nunca recebe clique, então pela regra de autoplay o som dele ficava mudo na prática.

**Gravações (CC0):**
- Pacote "Casino Audio" (1.1), de Kenney Vleugels (Kenney.nl): [kenney.nl/assets/casino-audio](https://kenney.nl/assets/casino-audio).
  - Baixado do [OpenGameArt](https://opengameart.org/content/54-casino-sound-effects-cards-dice-chips), publicado pelo próprio usuário "kenney". O site da Kenney recusa download por script, e isso não foi contornado.
  - Licença CC0 confirmada na página e no `License.txt` do pacote.
- Escolhidas as gravações de **um dado sobre a mesa**:
  - `die-throw-1/3/4` → `impact-1/2/3.mp3`.
  - `die-throw-2` (três batidas seguidas: o dado tombando e parando) → `settle.mp3`.
- Tratamento com ffmpeg (permitido pela CC0): silêncio inicial removido (a batida começa em ~5 ms, sincronizada com a animação), mono, fade-in de 3 ms e fade-out de 60 ms (sem cortes), MP3 96 kbps (toca em todos os navegadores). Total: ~27 KB.
- Créditos em `public/sounds/CREDITS.txt` e licença original em `public/sounds/LICENSE-Kenney-Casino-Audio.txt`.

**Sequência (sincronizada com o `Die3D`):**
- Início da animação: um "sopro" de ar muito suave (sintetizado).
- Cada quique (`IMPACTS`): uma gravação de impacto, mais fraca a cada quique (1 → 0,62 → 0,40), com variação de afinação de ±7%.
- Último toque: a gravação de acomodação.
- Revelação: o efeito do resultado, 60 ms depois, **só quando o resultado aparece**.
- A escolha da gravação e a afinação vêm do id da rolagem, então **todos ouvem a mesma sequência**. Sem animação: um toque e o resultado.

**Resultados (sintetizados, originais):**
- **Falha:** batida grave e terça menor descendente abafada.
- **Empate:** acorde suspenso neutro (Ré–Sol–Lá).
- **Sucesso:** arpejo maior ascendente com timbre de sino.
- **Sucesso com Estilo:** impacto, arpejo até o Dó agudo e um brilho suave (~1,3 s).
- Todos abaixo do volume dos dados. Mais baixos quando há rolagens na fila. Limitador no final para várias rolagens seguidas não somarem volume.

**Um som por navegador:**
- Cada passo ("id da rolagem : passo") toca uma única vez. Um registro compartilhado por `BroadcastChannel` (mesma origem, nunca sai do navegador) evita duplicação entre painel, notificação e outras abas.
- Um quadro que o autoplay ainda não liberou (o de notificação) **passa o som ao painel aberto**. Qualquer clique no painel ou numa notificação libera o quadro.
- A deduplicação e a fila de notificações não mudaram. O motor 1dF não foi tocado.

**Configurações (menu ⋯ → Efeitos):** Sons (desligado por padrão), **Volume** (0–100%, padrão 70%), **Prévia** (Falha, Empate, Sucesso, Estilo: a sequência completa com a duração escolhida). Tudo salvo localmente. Com o som desligado, nada toca e nenhum arquivo é carregado.

**Arquivos:**
- Novos: `public/sounds/{impact-1,impact-2,impact-3,settle}.mp3`, `CREDITS.txt`, `LICENSE-Kenney-Casino-Audio.txt`, `src/fx/sound.test.ts`.
- Modificados: `src/fx/sound.ts` (reescrito), `src/fx/settings.ts` (volume), `src/ui/Die3D.tsx` (`onStart` e indicação do último toque), `src/notify/NotifyCard.tsx`, `src/ui/RollViews.tsx`, `src/ui/CharacterCard.tsx` (volume e prévia), `src/styles.css`.

**Testes:**
- `npm test` **299/299** (6 novos de áudio): desligado = silêncio e nada carregado; cada passo uma vez só; só arquivos locais; mesma rolagem = mesma gravação e afinação; identidade de cada resultado; repasse do quadro bloqueado ao painel sem duplicar; volume limitado.
- `tsc` OK, build OK (`dist/sounds`).
- No navegador: os 4 MP3 decodificam, com início em ~5 ms e final em amplitude zero. Prévia acionada com clique real, só `/sounds/*.mp3` locais carregados, nenhum recurso externo, sem erros no console.

**Falta (exige o Owlbear real):**
- Ouvir de fato os sons (o painel do navegador de teste estava oculto).
- Confirmar se o Owlbear libera áudio no quadro de notificação. Se não liberar, quem estiver com o painel fechado só ouve as rolagens dos outros depois de clicar numa notificação.
- Testar duas sessões, várias rolagens seguidas e a fila.

### 22.1 Refinamento: dados rígidos (2026-11-29)
**Diagnóstico (medido):** os quatro arquivos anteriores (Kenney `die-throw`) têm centroide espectral de **250–600 Hz**, com 94–99% da energia abaixo de 1,5 kHz e quase nada acima de 5 kHz. Os OGG originais medem igual, então a conversão não era a causa: as gravações são de batidas surdas, não do estalo de dado rígido. O motor piorava o resultado:
- a afinação descia até 0,93×;
- o limitador tinha ataque de 3 ms e achatava o transiente;
- cada quique era uma batida única, sem os contatos de borda.

**Substituição:**
- Pacote "2 dice roll (29 throws)", do usuário *RPG* no [OpenGameArt](https://opengameart.org/content/2-dice-roll-29-throws), **CC0**: 29 gravações WAV de dados duros sobre superfície dura. Centroide 2,0–3,4 kHz, 45–65% da energia entre 1,5 e 5 kHz, menos de 3% abaixo de 300 Hz.
- Descartados por licença: Freesound 220744 (CC-BY 4.0), "5 dice rolling" (LGPL) e "multiple dice rolling" (CC-BY/GPL).
- O `.7z` usa LZMA, que o `tar` do Windows não abre, e o `py7zr` não instala no Python 3.15. Escrevi um extrator mínimo com o `lzma` da biblioteca padrão (scratchpad, fora do projeto).
- As gravações são lançamentos de dois dados. Recortei **contatos isolados** (5 impactos: ataque de 0,1–2 ms, centroide 2,3–3,1 kHz) e **finais de rolagem** (2 acomodações com os últimos contatos antes do repouso). Mapeamento exato em `public/sounds/CREDITS.txt`. Os arquivos da Kenney foram removidos do projeto.

**Motor:**
- Afinação de ±4% em torno de 1,0.
- Intensidade com ±6% de variação.
- Limitador com ataque de 20 ms: o estalo passa, só o acúmulo é contido.
- Em 2 de cada 3 quiques, um **contato de canto** 18–47 ms depois, a 22–37% da intensidade. Tudo determinístico pelo id da rolagem.
- Tempos, resultados (Falha/Empate/Sucesso/Estilo), multiplayer, deduplicação e fila não mudaram.

**Validação:**
- Mesma rolagem renderizada fora do navegador: centroide **594 → 3.361 Hz**, energia abaixo de 300 Hz **45,5% → 1,8%**, entre 1,5 e 5 kHz **5,6% → 51%**.
- No navegador: os 7 MP3 decodificam, o contato começa em 0–4 ms e termina em silêncio, os arquivos antigos não são mais servidos e nenhum recurso externo é carregado.
- `npm test` **299/299**, `tsc` OK, build OK.
- **Aprovado de ouvido pelo usuário** (2026-11-29), a partir dos WAV de comparação antes/depois.

### 22.2 Controles de áudio independentes (2026-11-29)
- **Preferências (`src/fx/settings.ts`):** `sound`/`volume` viraram duas categorias, **Som dos dados** (`diceSound`, `diceVolume`) e **Sons dos resultados** (`resultSound`, `resultVolume`).
  - Padrões para quem não tem preferência: ambos desligados (regra de autoplay), dados em 80% e resultados em 60%.
  - **Migração:** quem tinha a opção única herda o mesmo liga/desliga e o mesmo volume nas duas categorias, então a mistura anterior se mantém. Depois de salvas, as chaves novas prevalecem.
  - Tudo fica em `localStorage`, deste navegador. Nada entra no protocolo da sala.
- **Motor (`src/fx/sound.ts`):** um barramento por categoria, ambos antes do limitador. Lançamento, impactos e acomodação vão para "dados"; a revelação vai para "resultados". Cada categoria só toca se estiver ligada e no seu próprio volume, então mudar uma não altera a outra (nem o som que ainda está tocando). Os componentes sempre entregam os cues e o motor decide. O repasse entre quadros e a deduplicação continuam iguais.
- **Menu ⋯ → Efeitos:**
  - Dois grupos: "Som dos dados" (liga, volume, **Ouvir**: um lançamento completo, sem resultado) e "Sons dos resultados" (liga, volume, prévia **Falha/Empate/Sucesso/Estilo**: só o efeito).
  - As prévias respeitam a ativação e o volume de cada categoria.
- **Testes:**
  - `npm test` **301/301**, incluindo as **quatro combinações**, volumes separados (mudar um não mexe no outro), limites, padrões, migração e persistência. O repasse do quadro bloqueado ao painel continua passando.
  - `tsc` OK, build OK.
  - No navegador: com a preferência antiga real deste navegador, a migração manteve 70% nas duas; "só dados" deixou os controles de resultado desativados; o estado se manteve após recarregar. A preferência foi restaurada (ambos desligados).
- **Falta:** ouvir em duas sessões no Owlbear.

## 23. Auditoria pré-lançamento e correções de prioridade alta (2026-11-29)
Relatório completo entregue na conversa. Itens **altos** corrigidos:
- **Ficha longa não chegava ao mestre, sem aviso** (confirmado com sonda: 18.177 caracteres com 2 mestres, acima dos 16 KB do broadcast do Owlbear).
  - Agora vai **uma mensagem por mestre**, então o tamanho não cresce com o número de mestres. Na sonda: 2 × 9.140 caracteres, e os dois receberam.
  - Cálculo exato do tamanho cifrado: `messageChars`/`fitsMessage`/`sheetFitsShare` em `src/share/protocol.ts`. Teste confirma que cobre a mensagem real com acentos, com folga menor que 200.
  - Ficha que não cabe nem numa mensagem **não é enviada** e não quebra nada. O painel mostra um aviso ("o mestre não a recebe") e o seletor mostra "não enviada" em vez de "compartilhada". Se crescer depois de enviada, é retirada do mestre (`unshare`) em vez de ficar desatualizada em silêncio. Volta a ser enviada quando encolhe.
  - Edição do mestre grande demais: não é enviada nem reenviada em laço, e o painel do mestre avisa.
  - O mestre recém-chegado só conta como atendido depois que tudo foi enviado; uma falha de rede faz a próxima mudança da party tentar de novo.
  - A rede simulada dos testes agora recusa mensagens acima de 16 KB, como o Owlbear.
- **Licenças de terceiros ausentes do pacote:** `build.license` do Vite gera `dist/THIRD-PARTY-LICENSES.md` com o texto completo de cada dependência incluída: @owlbear-rodeo/sdk, events, immer, js-base64 (BSD-3), pdfjs-dist (Apache-2.0), preact, uuid.

**Testes:** `npm test` **307/307** (6 novos), `tsc` OK, build OK.

**Pendente da auditoria (não corrigido nesta etapa):**
- commit (decisão do usuário) e testes em duas sessões do Owlbear;
- itens médios: jogador promovido a mestre (sonda ainda falha), identidade vinda da mensagem quando o remetente não está na party, fila e histórico sem limite contra inundação, cópias do mestre sem limite e sem limpeza, fichas e chave por navegador (não por conta), troca de sala, manifest (`author`/`homepage_url`), questões legais (nome "Fate", atribuição CC-BY);
- itens baixos.

## 24. Auditoria, rodada 2: problemas médios e funcionais (2026-11-29)
Código inspecionado de novo antes de cada mudança. **Nada disto foi testado no Owlbear real**: tudo em ambiente simulado.

### Corrigido
- **Promoção/rebaixamento de mestre:**
  - `SheetBus.onSelfChange` (`OBR.player.onChange`): a party do Owlbear só lista os outros.
  - Uma única função (`refreshSelf`) aplica a transição de papel, venha de onde vier.
  - Ficha endereçada a mim quando ainda me acho jogador: o papel é consultado de novo no Owlbear antes de descartar (resolve a corrida em que o dono vê a promoção primeiro).
  - Rebaixado: as cópias **desse mestre** naquela sala são apagadas.
- **Identidade nas rolagens:** `src/sync/identity.ts`. Rolagem de conexão que a party ainda não lista **espera** (até 5 por conexão, 10 s, 20 conexões) e é gravada/notificada com a identidade do Owlbear, ou **descartada**. `playerId`/`playerName` da mensagem nunca são usados (histórico e notificações).
- **Horário do remetente:** limitado ao recebimento (`min(at, agora)`). Data no futuro não fica no topo nem empurra o histórico.
- **Fila de notificações:** até 4 esperando, mais a da tela. Cheia: cai a **mais antiga que espera**. Espera máxima de 15 s (a que passar disso é pulada). A rolagem continua no histórico. Deduplicação e ordem preservadas.
- **Retenção das cópias do mestre** (`sheetSync.ts`):
  - Cada cópia guarda `holderId` (o mestre para quem foi cifrada). A lista e a limpeza de uma conta nunca tocam as de outra conta no mesmo navegador.
  - Limites: 30 por jogador e 150 por sala para o mesmo mestre. Excedentes são **recusados**; nada existente é apagado para abrir espaço.
  - Expiram 60 dias depois do último encontro com o dono (cada encontro renova com a ficha completa) e somem ao ser rebaixado. Revogação pelo dono: `unshare`/manifesto, como antes.
- **Salas antigas:** o histórico de salas sem rolagem recebida há 90 dias é apagado ao iniciar (relógio local). A sala atual nunca é apagada. A organização da campanha (pequena) é mantida.
- **Troca de sala:** verificado no SDK. `OBR.room.id` vem do parâmetro `obrref` da URL do quadro, lido uma vez ao carregar (`common/getDetails.js` → `new MessageBus(origin, roomId)`); não há evento de troca de sala. Cada página pertence a uma sala; outra sala é outra página. Teste com o mesmo armazenamento e duas salas confirma o isolamento.
- **Categorias:** erro ao salvar é mostrado ao mestre (antes era ignorado); efeitos colaterais fora do atualizador de estado.
- **JSON:** tamanho conferido em `File.size` antes de ler (4 MB).
- **Conflito jogador × mestre:** a mensagem diz "O mestre X alterou esta ficha enquanto você editava" e o que cada botão faz.
- **Fechar o painel no meio de um salvamento:** cópia de emergência **síncrona** em `localStorage` ao ocultar/fechar. Ao reabrir, é aplicada só se a ficha guardada ainda for a revisão de onde a edição partiu (nunca sobrescreve uma versão mais nova).
- **Áudio com o painel fechado:** limitação do navegador (o quadro da notificação só toca depois de um clique nele). Agora não falha calado: quando ninguém pôde tocar, o cartão mostra "clique para ativar o som", e o clique libera.
- **Licenças:** além do arquivo gerado, `THIRD-PARTY-LICENSES-EMBEDDED.md` cobre o **core-js 3.51.0** (MIT), embutido no pdf.js (o gerador não o lista).
- **Limpeza:** CSS do seletor antigo, `canManageCampaign` e `clearRoomRolls` (sem uso) removidos. `.claude/` no `.gitignore`.

### Testes novos (339 no total)
Identidade (remetente forjado, tardio, expirado, inundação), horário futuro, fila cheia e espera vencida, promoção sem aviso próprio, rebaixamento sem tocar outra conta, retenção de 60 dias, limite de cópias, troca de sala, frequência e remetente fora da sala nas fichas, manifesto e resultado forjados, áudio com painel aberto e fechado, ligação com o SDK (`obrBus`, `obrSheetBus`), ponte entre páginas, página de fundo (ordem de início e falha), painel completo (rolar e intervalo), editor (sem nome), menu (compartilhar e áudio), recuperação após fechar, JSON grande, erro ao salvar categorias, limpeza de salas.

### Permanece
- **Exige decisão de arquitetura** (plano no relatório): armazenamento por conta do Owlbear, chave por sala, HKDF, fixação de chave no primeiro contato.
- `npm audit`: `uuid` <11.1.1 via SDK, alerta moderado em v3/v5/v6 com `buf`; o SDK só usa v4 → não explorável. Sem correção sem trocar a dependência do SDK.
- Aviso do build: pdf.js passa de 500 kB, mas é carregado só ao importar PDF. Mantido visível de propósito.
- Questões legais (nome "Fate", atribuição CC-BY) e manifest (`author`, `homepage_url`).
- Tudo que depende do Owlbear real (seção do relatório).

## 25. Rodada 3: isolamento por conta e criptografia v2 (2026-11-29)
Decisões do usuário: **separar por conta com rede de segurança**; **só v2, v1 recusado com aviso**. Nada testado no Owlbear real (ambiente simulado).

### Identidade disponível no SDK (verificado)
A documentação oficial (página Player) diz sobre `OBR.player.id`: "The user ID for this player. This will be shared if the same player joins a room multiple times". **Não documenta** se é igual entre salas diferentes, nem como fica para convidados sem conta, logout ou troca de conta. No código do SDK, o id chega no `OBR_READY` (`MessageBus.userId`). Nome e cor nunca são usados como identidade.

### 1. Isolamento por conta (`src/storage/db.ts`, `src/storage/account.ts`)
- **Banco por conta:** um banco IndexedDB por conta: `fate-roller.acct.<hash>`, com hash = SHA-256 de `fate-roller/account|<id>`, de modo que o id não aparece em claro na lista de bancos do navegador.
  - Popover e página de fundo chamam `bindAccount(OBR.player.id)` **antes** de qualquer leitura. Conta sem id → erro explícito, nunca uma alternativa silenciosa.
  - O id mudou no mesmo quadro (logout/login) → a página recarrega na conta nova.
- **O que fica separado:** chaves, fichas, cópias, campanha, histórico, pins, a cópia de emergência do editor (`fate-roller.draft:<banco>`) e o canal da ponte entre páginas (`fate-roller.sheets:<banco>`: duas contas abertas no mesmo navegador não se ouvem).
- **Fora do Owlbear (sem conta):** usa o banco do navegador `fate-roller`, que também são os dados de antes da separação.
- **Migração:**
  - Na primeira abertura com dados antigos não assumidos, aparece uma pergunta clara, com as fichas encontradas: "Sim, usar com esta conta" ou "Não, começar sem eles".
  - "Sim" **copia** todos os registros sem substituir nada que a conta já tenha, confere a cópia e só então grava a decisão (e uma marca no banco antigo).
  - Falha no meio: os dados antigos ficam intactos, a escolha continua aberta e repetir completa a cópia sem duplicar.
  - "Não" é lembrado por conta, e os dados antigos ficam para outra conta.
  - **Nada é apagado automaticamente.**
  - A página de fundo **não inicia o compartilhamento** antes da decisão. Senão, um banco vazio diria aos mestres que o jogador não tem fichas, e eles apagariam as cópias e edições pendentes. Corrigida a corrida em que a decisão chegava entre a checagem e a inscrição.
- **Rede de segurança:** ⋯ → "Fichas de outra identidade neste navegador…" lista os outros bancos (outras contas, dados de antes) e copia, com confirmação, sem apagar a origem. Isso cobre um id que mude entre salas, convidado que depois entra com conta, etc.
- **Limitação:** dentro do mesmo perfil de navegador, isto evita **mistura acidental**, não é barreira contra quem usa o computador (todos os bancos da origem podem ser lidos pelo DevTools). Para separação real: perfis de navegador diferentes.

### 2. Chaves por sala (`roomIdentity` em `src/share/crypto.ts`)
- **Ciclo de vida:**
  - Um par ECDH P-256 por conta e por sala, criado no primeiro uso naquela sala e guardado no banco da conta (chave privada não exportável, só `deriveBits`). Reconectar usa o mesmo par.
  - Publicado no metadado do jogador como `com.fate-roller/pubkey-v2` (`{ v: 2, jwk }`). A chave global v1 é **removida** do metadado ao publicar.
  - Some com o banco da conta.
- **Não associa:** salas diferentes têm chaves diferentes, então nada criptográfico liga a mesma pessoa entre salas.
- **Nada invalidado:** as cópias do mestre já estão guardadas decifradas, e edições pendentes são cifradas de novo no envio.

### 3. Protocolo v2 com HKDF
- **Derivação**, conferida na documentação MDN do Web Crypto (HKDF para entrada de alta entropia como ECDH; `info` separa contextos; `salt` do tamanho do hash, não secreto):
  - ECDH → `deriveBits(256)` → HKDF-SHA-256 com salt = SHA-256(`fate-roller/v2/salt|<sala>`) e info = `fate-roller/v2|<finalidade>|<id>:<impressão>><id>:<impressão>`;
  - resulta em uma chave AES-GCM-256 por **finalidade** (share/edit), **direção** e **sala**.
- **AAD** liga tipo, sala, ficha/edição, revisão/base e remetente→destinatário ao texto cifrado.
- **IV** de 96 bits aleatório ("never reuse an IV with the same key"): o emissor não repete na sessão; o receptor **descarta IV repetido** do mesmo remetente e finalidade (mensagem capturada e reenviada).
- **v1:**
  - mensagem v1 → `OutdatedProtocolError`, nunca lida;
  - quem só publica a chave v1 aparece em "usa uma versão antiga do FATE Roller… peça para atualizar" e não recebe nada;
  - versão desconhecida → recusada.
- **Atualização:** todos recarregam a sala com a versão nova. Quem não atualizar fica visível e isolado até atualizar. Sem janela de compatibilidade (decisão: não reabrir a associação entre salas).

### 4. Fixação da chave (`src/share/pins.ts`)
- **Primeiro contato:** a primeira chave vista por (sala, id do jogador) é registrada; mesma chave depois = confiável.
- **Chave diferente:**
  - o participante é **bloqueado** (nada enviado, nada aceito) e a mudança vai para o histórico;
  - o painel mostra as impressões digitais antes e agora, as datas e a sua própria impressão;
  - só **"Verifiquei: confirmar nova chave"** (com instrução de conferir por outro meio) passa a confiar, e a confirmação também entra no histórico.
- **Reconexão com a chave nova não confirma nada sozinha.**
- **Histórico** por participante: `first-seen` / `changed` / `confirmed`, com datas, no banco da conta.

### Testes
- `npm test` **358/358**.
- **Novos:** `src/storage/account.test.ts` (9), `src/share/crypto.test.ts` (6) e mais 4 em `sheetSync.test.ts`. Cobrem:
  - duas contas no mesmo navegador, migração, troca de conta e logout, dados antigos preservados após falha;
  - chaves por sala, separação HKDF, IV único e reenvio recusado;
  - chave alterada (bloqueio, aviso, confirmação auditada; reconexão não confirma), mesma chave na reconexão;
  - participante v1 e mensagem v1, rede de segurança.
- `tsc` OK, build OK, `npm audit` 2 moderados (uuid via SDK, não explorável).

### Riscos restantes
- Estabilidade do `OBR.player.id` entre salas e para convidados não documentada (a rede de segurança cobre perda de acesso; testar no Owlbear).
- A remoção da chave v1 do metadado usa `undefined` na atualização parcial; confirmar no Owlbear que a chave some.
- Separação por conta não é barreira contra quem usa o mesmo perfil do navegador.
- Fixação no primeiro contato não protege o próprio primeiro contato; a verificação das impressões digitais por outro meio fica a cargo das pessoas.

## 26. Renomeação para RollHaven (2026-11-29)
Só identidade e apresentação: nenhuma funcionalidade, dado, protocolo ou criptografia mudou.

- **Renomeado (o que as pessoas veem):**
  - manifest do Owlbear (`name`, `action.title`, `author`, descrição: "Uma extensão para Owlbear Rodeo com fichas de personagem, rolagens de dados, gerenciamento de personagens e sincronização de campanha.");
  - títulos das três páginas, mensagens da interface e de erro, prefixo dos registros no console (`[RollHaven]`);
  - créditos de som, comentários, `iniciar.cmd` (inclusive a checagem do manifesto) e nome do pacote em `package.json`/`package-lock.json` (`rollhaven`, pacote privado);
  - README novo.
- **Ícone novo (`public/icon.svg`):** um arco gótico (o "refúgio", *haven*) abrigando um dado girado com um ponto. Traço branco como antes, conferido de 16 a 96 px. Nenhum símbolo do Fate ou de terceiros.
- **Preservados de propósito (renomear perderia dados ou quebraria compatibilidade):**
  - bancos `fate-roller` e `fate-roller.acct.*`, incluindo o texto do hash da conta (`fate-roller/account|…`): mudá-lo deixaria órfão o banco de cada conta;
  - preferências `fate-roller.fx`/`.expanded`/`.openSections`/`.draft:*`/`.debug`/`.accounts`;
  - canais entre páginas `fate-roller.sheets:*` e `fate-roller.sfx`;
  - canais e metadados do Owlbear `com.fate-roller/roll`/`sheets`/`recent-rolls`/`pubkey`/`pubkey-v2` e o popover `com.fate-roller/notify`;
  - textos da derivação HKDF do protocolo v2 (`fate-roller/v2|…`);
  - formato de backup `fate-roller/sheet`, para que backups antigos continuem importando. A mensagem de erro cita o nome anterior.
- **Não renomeados (internos de desenvolvimento):** a mensagem da prévia `fateRollerPreviewSize` (só no modo dev, fora do build), o nome do servidor em `.claude/launch.json` (configuração local, no `.gitignore`) e a **pasta do projeto** (`Documents/Fate Roller`; mudar é decisão do usuário).
- "FATE Básico" continua onde se refere ao sistema de RPG.


## 27. Correções da auditoria final, primeira rodada (2026-11-30)

- `manifest.json`: descrição com 123 caracteres (limite do Owlbear: 128) e `permissions` declaradas (autoplay, clipboard-write) com o motivo de cada uma.
- Textos longos sem estourar o painel (`overflow-wrap: anywhere` nos blocos de texto livre). Conferido a 380 px e a 760 px.

## 28. Vários dispositivos por conta: protocolo v2 multi-dispositivo (2026-11-30)

Problema: o Owlbear dá o MESMO `player.id` a uma conta em qualquer navegador, mas cada navegador tem a sua chave. A v1 tratava "outra chave" como troca de chave, e o manifesto/unshare de um dispositivo apagava as cópias que vieram de outro (P1). As edições do mestre iam a qualquer dispositivo do dono (P2).

Arquitetura implementada:
- **Uma única forma de mensagem**: `{v:2, type:"sealed", kind, toId, toFp, fromFp, iv, ct}`. Tudo o que tem significado vai cifrado. `kind` ∈ share, edit, manifest, unshare, resync, edit-result, hello. Também as mensagens de controle são cifradas e autenticadas: a identidade do Owlbear sozinha não autoriza nada.
- **Endereçamento por dispositivo**: o destinatário é a impressão digital da chave (`toFp`). Cada dispositivo só abre o que é para a sua chave; o resto é ignorado em silêncio.
- **AAD** `v2|kind|sala|deId:deFp>paraId:paraFp`; HKDF com `purpose = kind`; AES-GCM com IV aleatório; ReplayGuard em memória.
- **`seq`** dentro do conteúdo cifrado, estritamente crescente por dispositivo emissor. O receptor guarda o maior valor por chave confiável (`lastSeq`, persistido), então uma mensagem antiga reenviada é recusada mesmo depois de recarregar a página.
- **Confiança** (`pins.ts`, registro v2 por participante e sala):
  - até 5 chaves confiáveis e 3 pendentes;
  - primeira chave por TOFU; toda chave nova fica pendente;
  - decisões explícitas com confirmação: Adicionar, Substituir, Recusar, Revogar, Restaurar;
  - chave revogada nunca volta sozinha ao reconectar;
  - histórico de até 100 eventos; último contato atualizado de hora em hora; marca "antigo" após 90 dias.
- **Migração v1 → v2 na leitura, sem gravar**: confiável continua confiável e pendente continua pendente, com o histórico preservado. Nada é promovido, revogado ou substituído. O registro só é regravado (e o evento `migrated` registrado) na primeira alteração real.
- **P1**:
  - cada cópia guarda `sourceFp`, e manifesto/unshare de um dispositivo só mexe nas cópias que vieram dele;
  - cópias antigas sem `sourceFp` nunca são apagadas por manifesto e não recebem origem presumida: um patch pede `resync`, e só o envio completo define a origem;
  - as alterações pendentes do mestre são preservadas.
- **P2**:
  - a edição vai só ao dispositivo de origem da cópia;
  - com a origem offline (ou desconhecida), ela espera e nunca é enviada a outro dispositivo;
  - o mecanismo de conflito foi mantido.
- **`hello`**: quando o mestre passa a confiar num dispositivo (Adicionar ou Restaurar), pede que ele reenvie as fichas, porque o que veio enquanto estava pendente foi recusado.
- **Troca de dispositivo**: depois que o dispositivo de origem foi revogado ou substituído, um envio COMPLETO de outro dispositivo confiável do mesmo dono assume a cópia (backup restaurado num computador novo). Enquanto a origem continua confiável, isso é recusado.
- **Própria conta**: os outros dispositivos da própria conta não geram registro nem aviso, e nada é trocado com eles.
- **Interface**: aviso acima da ficha para cada dispositivo pendente (Adicionar/Substituir/Recusar/Ver dispositivos) e o painel "Dispositivos confiáveis desta sala", no menu. O painel diz que a revogação é local e não apaga o que o outro dispositivo já recebeu.

Limitações conhecidas:
- ~~`seq` usava o relógio do emissor~~: corrigido na seção 29.
- A confiança é por navegador: revogar num navegador não revoga nos outros, nem nos outros participantes.
- O TOFU do primeiro contato continua: a primeira chave vista de um participante é aceita sem verificação.
- Ainda não foi testado com contas reais do Owlbear (só a rede simulada).

## 29. Contador anti-replay sem relógio (2026-11-30)

- **Remetente** (`src/share/seq.ts`): um contador por conta, sala e chave própria, gravado no banco da conta ao lado da chave da sala (`meta`, `seq.v2/<sala>/<fp>`). Cada valor é reservado numa transação do IndexedDB antes de ser usado. Assim, duas abas com a mesma chave nunca repetem um valor e uma recarga nunca o reutiliza. Se a gravação falhar, nada é enviado. O contador não usa o relógio e nunca dá a volta (para no maior inteiro seguro).
- **Receptor** (`pins.acceptSeq`): janela deslizante de 64 valores, gravada com a chave confiável (`lastSeq` + `seen`). Um valor maior que o último é aceito. Um valor mais antigo, dentro da janela e nunca visto, é aceito uma vez (entrega fora de ordem). Valores já vistos ou abaixo da janela são recusados. manifest e unshare só são aceitos se forem mais novos que tudo, porque uma remoção atrasada desfaria um compartilhamento mais recente.
- **Registros sem janela** (versão anterior): tudo até o `lastSeq` antigo conta como já visto.
- **Ordem das verificações**: primeiro a janela persistida, depois a guarda de IV em memória. Uma falha de gravação não deixa rastro, e a mensagem pode ser entregue de novo.
- Os erros do motor na página de fundo são capturados (já são registrados e reenviados mais tarde).

## 30. Correções da auditoria adversarial: A1, A2, M1, M2 (2026-11-30)

- **M1 (remoções)**:
  - cada chave confiável guarda as remoções no registro de confiança (`removed` por ficha e o último `manifest`);
  - um `share` dessa chave com sequência anterior a uma remoção da mesma ficha é recusado;
  - a verificação e o registro acontecem na mesma gravação atômica de `acceptSeq`;
  - remoções abaixo da janela de 64 são esquecidas, porque a janela já recusa mensagens tão antigas;
  - nunca se compara o contador de um dispositivo com o de outro.
- **A1 (primeiro envio)**:
  - mensagens de conexão ainda desconhecida, ou sem chave publicada, esperam em `PendingByConnection`: 40 por conexão, 10 conexões, 1 milhão de caracteres no total e 15 s;
  - ao serem liberadas, passam por TODA a validação de novo;
  - chaves pendentes ou revogadas continuam recusadas na hora;
  - o mestre envia um único `hello` a um dispositivo confiável novo que ficou 15 s sem mandar nada;
  - o dono reenvia no máximo uma vez a cada 10 s por dispositivo do mestre.
- **A2 (limitador)**: o destinatário (`toId`/`toFp`) é conferido antes do limitador. Mensagens para outros dispositivos não contam; as malformadas continuam contando.
- **M2 (edição em andamento)**: a decisão de enviar e a reserva do `inflight` acontecem dentro do mesmo `updateCopy`, e sai exatamente a edição gravada.

Limitações restantes:
- Uma mensagem que espere mais de 15 s é descartada; a recuperação vem pelo `hello`.
- A fila descarta as mensagens mais antigas de uma conexão quando passa de 40.
- M3, M4, M5 e os itens baixos da auditoria continuam abertos.

## 31. Confiabilidade multi-dispositivo: M3, M4, M5 (2026-11-30)

- **M3 (estado da origem)**:
  - o motor calcula, para cada cópia do mestre, o estado do dispositivo de origem e o grava em `meta`, em `origins/<sala>`;
  - os estados são: online e offline (presença atual no Owlbear), sem resposta, revogado, substituído, pendente e desconhecido;
  - "sem resposta" é só uma inferência: a origem está na sala e é confiável, mas foram 6 tentativas de edição sem resposta, ou passou 2,5 vezes o intervalo de reconciliação sem nenhuma mensagem;
  - qualquer mensagem válida ou reconexão recalcula o estado na hora;
  - as edições são reenviadas com intervalo crescente (10 s, 20 s, 40 s… até 10 min), no máximo 6 vezes; o contato com a origem, ou "Tentar de novo agora", retoma os envios;
  - **retenção**: cópias com alterações pendentes do mestre não expiram aos 60 dias; descartar exige ação explícita e confirmação; há aviso a partir de 50 dias;
  - quando uma ficha deixa de ser compartilhada e havia alterações pendentes, o mestre é avisado só com os nomes dos campos (`dropped/<sala>`).
- **M4 (mesma ficha vinda de dois dispositivos)**:
  - a mesma ficha chegando de outro dispositivo confiável do mesmo jogador é recusada; a cópia guarda só os metadados da colisão (`collision`), nunca o conteúdo;
  - o dispositivo que enviou recebe `share-refused`, cifrado, no máximo uma vez por ficha a cada 10 min, e isso gera um aviso local (`refused/<sala>`);
  - "Compartilhar como ficha separada" cria uma cópia com id novo e não altera a original;
  - a origem só passa ao outro dispositivo depois que o anterior for revogado.
- **M5 (reconciliação)**:
  - cada dispositivo de jogador envia o manifesto `sheets: [{ id, revision }]` a cada dispositivo de mestre já cumprimentado, a cada 3 min ±20%;
  - o manifesto antigo (`sheetIds`) continua aceito, com revisão `null`, que nunca é lida como remoção;
  - a sequência é reservada antes de ler as fichas (corpo calculado depois da reserva em `send`);
  - o mestre pede `resync` de fichas ausentes ou atrasadas: no máximo 5 por manifesto e 1 por ficha a cada 5 min;
  - se a versão do jogador for mais antiga que a do mestre, a cópia só é marcada, sem pedidos repetidos;
  - contato por manifesto renova a retenção (no máximo uma vez por dia).

Ainda aberto: um mestre rebaixado continua tendo apagadas as cópias da sala, inclusive com alterações pendentes (regra de privacidade anterior, que não foi mudada).
