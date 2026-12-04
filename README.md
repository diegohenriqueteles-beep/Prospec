# Gerenciador de Leads

Gerenciador local de leads e abordagens. Importa planilhas de qualquer formato, acompanha o andamento de cada contato e organiza os envios do dia. Roda como um servidor Node simples, sem dependências externas, e guarda tudo em um banco SQLite local.

## Requisitos

- [Node.js](https://nodejs.org/) 22.13 ou mais novo (recomendado: a versão LTS atual). O SQLite já vem embutido no Node.

## Como usar

1. Dê dois cliques em `Abrir CRM.bat` (ou rode `node app/server.js`).
2. Abra http://localhost:3535 no navegador.

Para usar outra porta: `set PORT=4000` antes de iniciar.

## Importar planilhas

O botão **Subir planilha** aceita qualquer `.xlsx`, mesmo fora do padrão:

1. Escolha o arquivo e o nome da tabela (nova ou existente).
2. O app sugere a aba, a linha do cabeçalho e a coluna de cada campo (nome, telefone, cidade, site etc.). Confira e ajuste o que precisar. Para planilhas sem cabeçalho, use `0` na linha do cabeçalho.
3. Clique em **Converter e conferir** para ver quantos leads são novos e quantos repetidos, e depois em **Importar para o CRM**.

Só o campo **Nome** é obrigatório. Leads repetidos (mesmo telefone, link do Maps ou nome na mesma cidade) são ignorados.

## Buscar leads (opcional)

O botão **Buscar leads** pesquisa empresas no Google Maps (Google Places API) e grava os resultados no CRM, ignorando repetidos. Sem chave cadastrada, o app continua funcionando como organizador.

1. Crie uma chave de API do Google Cloud com a **Places API (New)** ativada.
2. Em **Buscar leads > Chaves de API**, cole a chave e salve.
3. Informe o que buscar e escolha **onde**: uma cidade, um estado inteiro ou o Brasil inteiro. O texto buscado vira o nome da tabela.
   - O Google devolve no máximo 60 resultados por consulta. Por isso, em estado ou país o app pesquisa **cidade por cidade**, das maiores para as menores (lista e população do IBGE, gratuita e sem chave). Você escolhe quantas cidades (5 a 100) e quantos resultados por cidade (20 a 60).
   - Antes de começar, o app mostra o total de consultas ao Google Places e pede confirmação, porque cada consulta consome a cota da sua chave. A busca roda em segundo plano na tela, mostra o andamento e pode ser cancelada. O que já foi encontrado fica salvo.
4. Opcional: cadastre uma chave da Anthropic para dar nota de potencial (1 a 5) aos leads. A IA usa só os dados do Google e não busca informações novas.

As chaves ficam em `data/config.json`, só no seu computador, fora do Git. O Google não informa o Instagram, então esse campo fica vazio.

## Estrutura

```
Gerenciador de Leads/
├── Abrir CRM.bat      # inicia o servidor e abre o navegador
├── app/
│   ├── server.js      # servidor HTTP, banco SQLite, API e importação
│   ├── search.js      # busca de leads (Google Places e IA opcional)
│   ├── public/        # interface (index.html, app.js, style.css)
│   └── vendor/        # biblioteca SheetJS (xlsx) embutida
└── data/              # (fora do Git) crm.sqlite, backups e config.json
```

## Dados e backups

- Os leads ficam em `data/crm.sqlite`. Um backup por dia é salvo em `data/backups/` (os 14 mais recentes são mantidos).
- Se existir um `data/crm.json` de uma versão anterior, ele é migrado para o SQLite na primeira execução e renomeado para `crm.json.migrado`.
- O botão **Exportar Excel** gera uma planilha com todos os leads e o andamento.
- `data/` e `*.xlsx` estão no `.gitignore`, porque contêm contatos de terceiros. O repositório guarda só o código. Para usar em outra máquina, copie a pasta `data/`.

## Funcionalidades

- Cadastro e organização de leads, com etapa de andamento (mensagem enviada, ligação, respondeu).
- Follow-ups, observações por lead, envios do dia e ações em lote.
- Importação de planilhas com mapeamento de colunas e exportação para `.xlsx`.

## Licença

Uso pessoal.
