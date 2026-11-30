# Gerenciador de Leads

Gerenciador local de leads e abordagens. Importa planilhas, acompanha o andamento de cada contato e organiza os envios do dia. Não busca leads novos: organiza os que você já tem. Roda como um servidor Node simples, sem dependências externas, e guarda tudo em um arquivo JSON.

## Requisitos

- [Node.js](https://nodejs.org/) (LTS)

## Como usar

1. Dê dois cliques em `Abrir CRM.bat` (ou rode `node app/server.js`).
2. Abra http://localhost:3535 no navegador.

Para usar outra porta: `set PORT=4000` antes de iniciar.

## Estrutura

```
Prospec/
├── Abrir CRM.bat      # inicia o servidor e abre o navegador
├── app/
│   ├── server.js      # servidor HTTP, API e leitura/escrita de planilhas
│   ├── public/        # interface (index.html, app.js, style.css)
│   └── vendor/        # biblioteca SheetJS (xlsx) embutida
└── data/              # (fora do Git) crm.json e backups
```

## Buscar leads (opcional)

O botão **Buscar leads** pesquisa empresas no Google Maps (Google Places API) e grava os resultados no CRM, ignorando repetidos. Sem chave cadastrada, o app continua funcionando como organizador.

1. Crie uma chave de API do Google Cloud com a **Places API (New)** ativada.
2. Em **Buscar leads > Chaves de API**, cole a chave e salve.
3. Informe o que buscar e a cidade. O texto buscado vira o nome da tabela. Cada busca traz até 60 resultados e consome a cota da sua chave.
4. Opcional: cadastre uma chave da Anthropic para dar nota de potencial (1 a 5) aos leads. A IA usa só os dados do Google e não busca informações novas.

As chaves ficam em `data/config.json`, só no seu computador, fora do Git. O Google não informa o Instagram, então esse campo fica vazio.

## Funcionalidades

- Cadastro e organização de leads, com etapa de andamento (mensagem enviada, ligação, respondeu).
- Importação e exportação de planilhas `.xlsx`.
- Backups automáticos em `data/backups/`.

## Dados e privacidade

As pastas e arquivos com leads (`data/` e `*.xlsx`) estão no `.gitignore`, porque contêm contatos de terceiros. O repositório guarda só o código. Para usar em outra máquina, copie `data/` manualmente.

## Licença

Uso pessoal.
