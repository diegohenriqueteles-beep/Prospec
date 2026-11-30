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

## Funcionalidades

- Cadastro e organização de leads, com etapa de andamento (mensagem enviada, ligação, respondeu).
- Importação e exportação de planilhas `.xlsx`.
- Backups automáticos em `data/backups/`.

## Dados e privacidade

As pastas e arquivos com leads (`data/` e `*.xlsx`) estão no `.gitignore`, porque contêm contatos de terceiros. O repositório guarda só o código. Para usar em outra máquina, copie `data/` manualmente.

## Licença

Uso pessoal.
