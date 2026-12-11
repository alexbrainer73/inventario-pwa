# Conferência de Inventário (PWA)

App mobile instalável para conferir estoque contra uma lista esperada. Funciona offline.

![Telas do app](docs/telas.png)

## Recursos
- Leitura de código de barras pela câmera (EAN-13/8, UPC, Code128/39, ITF, QR, DataMatrix).
  Usa a API nativa `BarcodeDetector` (Android/Chrome) e cai para ZXing (iPhone/Safari, Firefox).
- Também aceita leitor USB/Bluetooth (modo teclado) ou digitação + Enter.
- Importa lista CSV (`codigo;descricao;esperado`, separador `;` `,` ou tab, UTF-8 ou Excel/ANSI).
- Status por item: OK, Falta, Sobra, Pendente, Não cadastrado. Filtros e busca.
- Ajuste fino (+/−, quantidade exata), desfazer leituras, quantidade por leitura (ex.: caixa com 12).
- Bipe e vibração, lanterna (quando o aparelho suporta), leitura contínua sem bipar duas vezes.
- Exporta CSV de resumo (1ª e 2ª contagem, diferença) e CSV com todos os registros.
- Dados salvos no próprio aparelho (localStorage). Service worker deixa tudo offline.

## Novidades da versão 2
- **Contagem cega** (padrão ligado): quem conta não vê a quantidade esperada nem divergências.
  O resultado só aparece em Resumo → "Revelar resultado neste aparelho".
- **2ª contagem das divergências**: em Resumo, os itens com falta, sobra ou fora da lista voltam para
  recontagem. A 1ª contagem fica guardada; o app avisa se quem reconta é quem fez a 1ª.
  Cada leitura registra quem contou e quando (veja em Detalhes → Histórico ou no CSV de registros).
- **Lote e validade** por leitura, com destaque de vencido / vence em 30 dias.
  Etiquetas GS1 (DataMatrix / GS1-128) preenchem lote e validade automaticamente.
- **Local / endereço** por leitura (digitado ou lendo uma etiqueta `LOC:A-01-03`) e resumo por local.
- **Vários conferentes**: cada aparelho registra o nome de quem conta. Em Ajustes → Equipe,
  "Enviar conferência" gera um arquivo `.json` e "Juntar arquivo" mescla as contagens de outro
  aparelho sem duplicar (exclusões também são respeitadas).
- **Item fora da lista**: ao ler um código desconhecido abre uma ficha para descrição e foto.
  Fotos ficam no IndexedDB e vão junto no arquivo da equipe.

Os dados da versão 1 são convertidos automaticamente.

## Rodar em desenvolvimento
```bash
npm install      # só necessário para atualizar a lib ZXing (já vem em public/vendor)
npm run dev      # http://localhost:5173
```

A câmera só funciona em **HTTPS** ou `localhost`. Para testar no celular, publique a pasta
`public/` em qualquer hospedagem estática com HTTPS (GitHub Pages, Netlify, Vercel, Cloudflare Pages).

Ao mudar arquivos, incremente `VERSAO` em `public/sw.js` para os aparelhos baixarem a nova versão.
