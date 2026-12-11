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
- Exporta CSV com diferenças (abre direto no Excel) ou compartilha pelo celular.
- Dados salvos no próprio aparelho (localStorage). Service worker deixa tudo offline.

## Rodar em desenvolvimento
```bash
npm install      # só necessário para atualizar a lib ZXing (já vem em public/vendor)
npm run dev      # http://localhost:5173
```

A câmera só funciona em **HTTPS** ou `localhost`. Para testar no celular, publique a pasta
`public/` em qualquer hospedagem estática com HTTPS (GitHub Pages, Netlify, Vercel, Cloudflare Pages).

Ao mudar arquivos, incremente `VERSAO` em `public/sw.js` para os aparelhos baixarem a nova versão.
