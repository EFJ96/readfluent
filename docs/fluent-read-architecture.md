# Fluent Read — desenvolvimento e sincronização

## Ambiente existente
- Produção: https://readfluent.eduardofacioli.com.br/
- Worker e D1 existentes: `readfluent`, binding `RF_LIBRARY_DB`.
- Firebase Auth: projeto existente, sem alterar o identificador das contas.
- Deploy: Cloudflare Builds, branch main, `npx wrangler deploy`.
- `FIREBASE_API_KEY`: variável do Worker; não colocar credenciais no repositório.

## Referências de produto
- Readest: https://github.com/readest/readest — biblioteca, leitura imersiva, sincronização entre dispositivos.
- Folio: https://github.com/3trnty/Folio — estante e leitura com interface discreta.
- Cloudflare D1: https://developers.cloudflare.com/d1/platform/limits/ — limites de armazenamento e requisições.
A implementação é própria, sem copiar código desses projetos.

## Contrato de sincronização
A conta é identificada pelo Firebase UID verificado pelo servidor. IndexedDB armazena rascunhos pendentes e a última cópia confirmada. O Worker confirma a revisão e o hash antes de marcar um livro como presente na nuvem. Conflitos usam uma base comum quando disponível, combinam importações independentes, tombstones de exclusão, cache de tradução e cartões. Sem base comum, preservam livros independentes. O cliente consulta a nuvem ao recuperar foco, reconectar e periodicamente enquanto visível.

## Validação manual antes de considerar uma versão estável
1. Abrir computador e celular com a mesma conta; conferir o e-mail mostrado.
2. Importar um PDF no computador e confirmar o selo Na nuvem.
3. No celular, tocar Sincronizar agora e conferir capa, livro e posição.
4. Importar livros diferentes em cada dispositivo e confirmar que ambos aparecem.
5. Alterar página, salvar cartões, revisar e conferir atualização no outro dispositivo.
6. Desconectar a rede; abrir um livro previamente armazenado e voltar online.
7. Excluir um livro apenas em uma conta de teste; conferir que ele não reaparece.

## Limites e próximos passos
A biblioteca permanece em snapshots de até 24 MiB por requisição. A importação salva conteúdo extraído, não necessariamente o PDF original. A tradução usa um endpoint gratuito não oficial do Google e permanece condicionada à autorização e disponibilidade. Revisar crescimento de snapshots no D1; migrar para conteúdo por livro e armazenamento de objetos quando necessário, sem apagar os dados de produção. Testes reais autenticados em dois dispositivos são indispensáveis. Não remover IndexedDB ou alterar o domínio para tentar resolver um problema de sincronização.
