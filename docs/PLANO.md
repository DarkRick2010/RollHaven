# FATE Roller — Auditoria técnica e plano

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

## 15. Pendências e riscos conhecidos

Limitações técnicas da Fase 4 (aceitas, detalhadas na seção 14):
- Quem entra depois recupera só as **10 rolagens recentes de cada jogador que ainda está na sala**.
- As rolagens de **jogadores que já saíram** não são recuperáveis por quem entra depois.
- O **horário** é o do relógio do computador de quem rolou.
- O **limite de tamanho dos metadados de jogador** não é documentado pelo Owlbear; o snapshot usa cerca de 4 kB.

Outras:
- Limites de tamanho de metadados e broadcast: **resolvido** (seção 13): broadcast 16 KB; sala 16 kB; jogador sem limite documentado.
- Conferir no Cloudflare, depois da primeira publicação, se o worker `.mjs` do pdf.js é servido como JavaScript (seção 10).
- Publicação na loja oficial exige PR no repositório `owlbear-rodeo/extensions` — Fase 5.
