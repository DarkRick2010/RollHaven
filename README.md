# RollHaven

Uma extensão para Owlbear Rodeo com fichas de personagem, rolagens de dados, gerenciamento de personagens e sincronização de campanha.

Feita para jogar FATE Básico entre amigos e disponível para quem quiser usar. É um projeto gratuito e comunitário, não um produto comercial.

Repositório: https://github.com/DarkRick2010/RollHaven

## O que faz

- **Fichas:** importar a ficha em PDF de FATE Básico (campos preenchíveis), criar, editar com salvamento automático, organizar e fazer backup em JSON (exportar e importar).
- **Formatação Markdown:** nos campos de texto livre (aspectos, proezas, extras e descrição), você digita a sintaxe Markdown no próprio campo, como `**negrito**`, `*itálico*`, `~~tachado~~`, `# título`, `- lista`, `> citação` e `` `código` ``. A formatação aparece quando a ficha é exibida; não há editor visual separado, e o texto fica guardado exatamente como foi digitado.
- **Rolagens:** 1dF (um dado Fate: −1, 0 ou +1) + perícia + modificador, contra dificuldade ou oposição, com classificação do resultado. Dado 3D, notificações para a sala (também com o painel fechado) e histórico.
- **Campanha:** o mestre vê as fichas que os jogadores compartilham, edita essas fichas (o jogador recebe e aplica; conflitos são mostrados, nada é sobrescrito em silêncio), cria NPCs e organiza tudo em categorias.
- **Vários dispositivos:** cada navegador tem a sua chave; dispositivos novos ficam pendentes até serem confirmados, e podem ser revogados ou restaurados em "Dispositivos confiáveis desta sala". Edições feitas com alguém offline são entregues quando a pessoa volta.
- **Sons:** sons de dados e dos resultados, com controles separados.

## Privacidade

- **Onde ficam os dados:** fichas, histórico e configurações ficam no navegador (IndexedDB), separados por conta do Owlbear. Não há servidor próprio, conta, rastreamento nem requisições a outros sites: a extensão só carrega os próprios arquivos.
- **Rolagens:** vão para todos na sala com o nome do jogador e do personagem, a perícia e o nível, o dado, o modificador, o alvo e o resultado. As últimas rolagens também ficam nos metadados do jogador na sala, para quem entrar depois. Nunca vai a ficha.
- **Compartilhamento com o mestre:** opcional por ficha (ligado por padrão em fichas novas de personagem) e cifrado de ponta a ponta. Cada sala usa um par de chaves próprio por navegador; outros participantes veem apenas que houve uma mensagem, para quem e de que tipo, nunca o conteúdo.
- **Dispositivos:** a primeira chave vista de um participante é aceita; qualquer dispositivo novo fica pendente até ser confirmado. Revogar vale só no seu navegador e não apaga o que o outro dispositivo já recebeu.
- **Cópias do mestre:** ficam no navegador do mestre enquanto ele for mestre na sala. Somem quando o jogador para de compartilhar ou após 60 dias sem contato, exceto quando há alterações do mestre ainda não entregues: essas ficam até o mestre descartá-las.

## Usar no Owlbear Rodeo

**Ainda não existe endereço público de instalação.** Quando a extensão estiver hospedada, o endereço do `manifest.json` será informado aqui; então basta adicioná-lo no Owlbear Rodeo (Extensões → Adicionar extensão). Por enquanto, dá para usar a versão de desenvolvimento local (abaixo).

Publicação: o conteúdo de `dist/` precisa ser servido na **raiz** de um endereço HTTPS (por exemplo `https://rollhaven.exemplo/manifest.json`), não numa subpasta: o manifesto e os arquivos usam caminhos absolutos (`/icon.svg`, `/assets/…`, `/sounds/…`).

## Requisitos

- **Para usar:** Owlbear Rodeo num navegador atual com IndexedDB e Web Crypto. Os dados ficam no navegador: limpar os dados do site apaga as fichas e a chave daquele navegador (faça backup em JSON).
- **Para desenvolver:** Node.js 22.22.2 ou mais novo na linha 22 (ou 24.15+, ou 26+) e npm. O servidor e o build (Vite 8) funcionam desde o Node 20.19 / 22.12, mas os testes (Vitest 5 e jsdom 31) exigem as versões acima.

## Desenvolvimento

```
npm install
npm run dev      # servidor local em http://localhost:5173 (manifesto: /manifest.json)
npm test         # testes automatizados
npm run build    # versão de produção em dist/
```

No Windows, `iniciar.cmd` faz as verificações e abre o servidor local.

## Limitações conhecidas

- A interface está em português.
- A importação de PDF reconhece só o modelo de ficha preenchível de FATE Básico em português; outros PDFs abrem o editor manual com os campos encontrados.
- A extensão ainda não está na loja do Owlbear e ainda não tem endereço público de instalação.
- Safari e Brave ainda não foram testados.
- A confiança em dispositivos vale por navegador: revogar um dispositivo não apaga o que ele já recebeu.
- Fichas muito longas podem passar do limite de mensagem do Owlbear; nesse caso não são compartilhadas, e o aviso pede para encurtar os textos.
- No Markdown, links mostram só o texto e imagens mostram só a descrição (nada é carregado); o texto das consequências não é formatado.

## Créditos e licenças

- **Código do RollHaven:** licença MIT, ver [`LICENSE`](LICENSE). Ela cobre apenas o código deste projeto. Dependências, fonte, sons e o conteúdo baseado em Fate seguem as próprias licenças, listadas abaixo.
- Licenças das dependências incluídas no pacote: `THIRD-PARTY-LICENSES.md` (gerado no build) e `public/THIRD-PARTY-LICENSES-EMBEDDED.md`.
- Fonte Manrope (SIL Open Font License 1.1): `public/fonts/OFL-Manrope.txt`.
- Sons de dados (CC0): `public/sounds/CREDITS.txt`.
- Fate™ é uma marca da Evil Hat Productions, LLC. Este projeto não é afiliado nem endossado pela Evil Hat.
- This work is based on Fate Core System and Fate Accelerated Edition (found at https://www.faterpg.com/), products of Evil Hat Productions, LLC, developed, authored, and edited by Leonard Balsera, Brian Engard, Jeremy Keller, Ryan Macklin, Mike Olson, Clark Valentine, Amanda Valentine, Fred Hicks, and Rob Donoghue, and licensed for our use under the Creative Commons Attribution 3.0 Unported license (https://creativecommons.org/licenses/by/3.0/).
- O RollHaven se chamava FATE Roller. Alguns identificadores internos mantêm o nome antigo de propósito, para que dados, configurações e o protocolo continuem compatíveis.
