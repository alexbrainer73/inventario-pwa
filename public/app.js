// Conferência de Inventário — PWA (JavaScript puro, sem build)
const VERSAO_APP = '1.0.0';
const CHAVE = 'inventario:estado';
const CHAVE_OPC = 'inventario:opcoes';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------- Estado e persistência ----------
const estadoVazio = () => ({ nome: '', criadoEm: null, itens: {}, ordem: [], log: [] });
let estado = carregar(CHAVE, estadoVazio());
let opcoes = carregar(CHAVE_OPC, { som: true, vibrar: true, continuo: true });
let ultimoCodigo = null;
let filtroAtual = 'todos';

function carregar(chave, padrao) {
  try { return { ...padrao, ...JSON.parse(localStorage.getItem(chave)) }; } catch { return padrao; }
}
let timerSalvar;
function salvar() {
  clearTimeout(timerSalvar);
  timerSalvar = setTimeout(() => {
    try { localStorage.setItem(CHAVE, JSON.stringify(estado)); }
    catch { toast('Não foi possível salvar (armazenamento cheio?)', true); }
  }, 150);
}
window.addEventListener('pagehide', () => localStorage.setItem(CHAVE, JSON.stringify(estado)));

// ---------- Regras ----------
function statusItem(i) {
  if (i.novo) return 'novo';
  if (i.contado === 0 && i.esperado > 0) return 'pendente';
  if (i.contado === i.esperado) return 'ok';
  return i.contado < i.esperado ? 'falta' : 'sobra';
}
const ROTULO = { ok: 'OK', falta: 'Falta', sobra: 'Sobra', pendente: 'Pendente', novo: 'Não cadastrado' };
const fmt = (n) => (Math.round(n * 1000) / 1000).toLocaleString('pt-BR');
const arred = (n) => Math.round(n * 1000) / 1000;

function registrar(codigoBruto, qtd) {
  const codigo = String(codigoBruto).trim();
  if (!codigo) return;
  if (!Number.isFinite(qtd) || qtd === 0) qtd = 1;
  let item = estado.itens[codigo];
  if (!item) {
    item = estado.itens[codigo] = { codigo, descricao: 'Item não cadastrado', esperado: 0, contado: 0, novo: true };
    estado.ordem.push(codigo);
  }
  item.contado = arred(Math.max(0, item.contado + qtd));
  estado.log.unshift({ codigo, qtd, ts: Date.now() });
  estado.log.length = Math.min(estado.log.length, 300);
  ultimoCodigo = codigo;
  feedback(item.novo ? 'erro' : 'ok');
  salvar();
  render();
}

function definir(codigo, valor) {
  const item = estado.itens[codigo];
  if (!item || !Number.isFinite(valor) || valor < 0) return;
  const delta = arred(valor - item.contado);
  if (delta === 0) return;
  item.contado = arred(valor);
  estado.log.unshift({ codigo, qtd: delta, ts: Date.now(), ajuste: true });
  salvar();
  render();
}

// ---------- Feedback (bipe/vibração) ----------
let audioCtx;
function feedback(tipo) {
  if (opcoes.vibrar && navigator.vibrate) navigator.vibrate(tipo === 'ok' ? 60 : [80, 60, 80]);
  if (!opcoes.som) return;
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = tipo === 'ok' ? 1650 : 420;
    g.gain.value = 0.12;
    o.connect(g).connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + (tipo === 'ok' ? 0.09 : 0.25));
  } catch { /* sem áudio */ }
}

let timerToast;
function toast(msg, erro = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('erro', erro);
  t.classList.add('show');
  clearTimeout(timerToast);
  timerToast = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- Renderização ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function totais() {
  const lista = estado.ordem.map((c) => estado.itens[c]);
  const t = { itens: 0, ok: 0, falta: 0, sobra: 0, pendente: 0, novo: 0, esperado: 0, contado: 0, conferidos: 0 };
  for (const i of lista) {
    const s = statusItem(i);
    t[s]++;
    if (!i.novo) { t.itens++; t.esperado += i.esperado; if (i.contado > 0 || i.esperado === 0) t.conferidos++; }
    t.contado += i.contado;
  }
  return t;
}

function liItem(i, extra = '') {
  const s = statusItem(i);
  const dif = arred(i.contado - i.esperado);
  return `<li class="clicavel" data-codigo="${esc(i.codigo)}">
    <div class="info"><strong>${esc(i.descricao)}</strong><small>${esc(i.codigo)} · <span class="badge ${s}">${ROTULO[s]}</span>${extra}</small></div>
    <div class="num"><b>${fmt(i.contado)}</b><small class="muted"> / ${fmt(i.esperado)}</small>
      ${dif !== 0 && s !== 'pendente' ? `<br><small style="color:var(--${dif < 0 ? 'falta' : 'sobra'})">${dif > 0 ? '+' : ''}${fmt(dif)}</small>` : ''}</div>
  </li>`;
}

function render() {
  const t = totais();
  $('#titulo').textContent = estado.nome || 'Inventário';
  $('#subtitulo').textContent = estado.ordem.length
    ? `${t.itens} itens · ${fmt(t.contado)} unidades contadas`
    : 'Nenhuma lista carregada — vá em Ajustes';

  // Progresso
  const pct = t.itens ? Math.round((t.conferidos / t.itens) * 100) : 0;
  $('#progresso-pct').textContent = `${pct}%`;
  $('#progresso-barra').style.width = `${pct}%`;
  $('#progresso-detalhe').textContent = t.itens
    ? `${t.conferidos} de ${t.itens} itens com contagem · ${t.ok} OK · ${t.falta} com falta · ${t.sobra + t.novo} com sobra`
    : 'Sem lista? Você pode contar mesmo assim — os itens entram como “não cadastrado”.';

  // Último lido
  const u = ultimoCodigo && estado.itens[ultimoCodigo];
  $('#ultimo').hidden = !u;
  if (u) {
    const s = statusItem(u);
    $('#ultimo').className = `card ultimo ${s}`;
    $('#ultimo-badge').className = `badge ${s}`;
    $('#ultimo-badge').textContent = ROTULO[s];
    $('#ultimo-codigo').textContent = u.codigo;
    $('#ultimo-desc').textContent = u.descricao;
    $('#ultimo-contado').textContent = fmt(u.contado);
    $('#ultimo-esperado').textContent = fmt(u.esperado);
  }

  // Log
  $('#lista-log').innerHTML = estado.log.slice(0, 15).map((l, idx) => {
    const i = estado.itens[l.codigo];
    const hora = new Date(l.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `<li class="clicavel" data-log="${idx}">
      <div class="info"><strong>${esc(i?.descricao ?? l.codigo)}</strong><small>${esc(l.codigo)} · ${hora}${l.ajuste ? ' · ajuste' : ''}</small></div>
      <div class="num"><b>${l.qtd > 0 ? '+' : ''}${fmt(l.qtd)}</b></div></li>`;
  }).join('') || '<li class="vazio">Nenhuma leitura ainda</li>';

  renderItens();
  renderResumo(t);
}

function renderItens() {
  const termo = $('#busca').value.trim().toLowerCase();
  const lista = estado.ordem.map((c) => estado.itens[c]).filter((i) => {
    const s = statusItem(i);
    if (filtroAtual !== 'todos' && !(s === filtroAtual || (filtroAtual === 'sobra' && s === 'novo'))) return false;
    return !termo || i.codigo.toLowerCase().includes(termo) || i.descricao.toLowerCase().includes(termo);
  });
  const LIM = 300;
  $('#lista-itens').innerHTML = lista.slice(0, LIM).map((i) => liItem(i)).join('')
    + (lista.length > LIM ? `<li class="vazio">+${lista.length - LIM} itens — refine a busca</li>` : '')
    || '<li class="vazio">Nenhum item</li>';
}

function renderResumo(t) {
  const kpi = (v, r) => `<div class="kpi"><b>${v}</b><span>${r}</span></div>`;
  $('#kpis').innerHTML = kpi(t.itens, 'itens na lista') + kpi(t.ok, 'itens OK')
    + kpi(t.falta + t.pendente, 'itens com falta') + kpi(t.sobra + t.novo, 'itens com sobra')
    + kpi(fmt(t.esperado), 'unidades esperadas') + kpi(fmt(t.contado), 'unidades contadas');
  const div = estado.ordem.map((c) => estado.itens[c]).filter((i) => statusItem(i) !== 'ok')
    .sort((a, b) => Math.abs(b.contado - b.esperado) - Math.abs(a.contado - a.esperado));
  $('#lista-div').innerHTML = div.slice(0, 200).map((i) => liItem(i)).join('') || '<li class="vazio">Nenhuma divergência 🎉</li>';
}

// ---------- Navegação ----------
function irPara(tela) {
  $$('.tela').forEach((s) => s.classList.toggle('ativa', s.id === `tela-${tela}`));
  $$('.tabbar button').forEach((b) => b.classList.toggle('ativo', b.dataset.tela === tela));
  if (tela !== 'contar') fecharScanner();
  window.scrollTo(0, 0);
}
$$('.tabbar button').forEach((b) => b.addEventListener('click', () => irPara(b.dataset.tela)));

// ---------- Entrada manual / leitor Bluetooth (teclado) ----------
$('#form-manual').addEventListener('submit', (e) => {
  e.preventDefault();
  const cod = $('#input-codigo').value;
  if (!cod.trim()) return;
  registrar(cod, parseFloat(String($('#input-qtd').value).replace(',', '.')));
  $('#input-codigo').value = '';
  $('#input-codigo').focus();
});

$$('[data-ajuste]').forEach((b) => b.addEventListener('click', () => {
  if (ultimoCodigo) definir(ultimoCodigo, estado.itens[ultimoCodigo].contado + Number(b.dataset.ajuste));
}));
$('#btn-definir').addEventListener('click', () => ultimoCodigo && perguntarQtd(ultimoCodigo));

function perguntarQtd(codigo) {
  const i = estado.itens[codigo];
  const r = prompt(`${i.descricao}\n${i.codigo}\n\nQuantidade contada:`, String(i.contado).replace('.', ','));
  if (r === null) return;
  const v = parseFloat(r.replace(',', '.'));
  if (!Number.isFinite(v) || v < 0) return toast('Quantidade inválida', true);
  ultimoCodigo = codigo;
  definir(codigo, v);
}

function aoClicarLista(e) {
  const li = e.target.closest('li[data-codigo]');
  if (li) perguntarQtd(li.dataset.codigo);
}
$('#lista-itens').addEventListener('click', aoClicarLista);
$('#lista-div').addEventListener('click', aoClicarLista);

$('#lista-log').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-log]');
  if (!li) return;
  const l = estado.log[Number(li.dataset.log)];
  const i = estado.itens[l.codigo];
  if (!i || !confirm(`Desfazer ${l.qtd > 0 ? '+' : ''}${fmt(l.qtd)} em "${i.descricao}"?`)) return;
  i.contado = arred(Math.max(0, i.contado - l.qtd));
  estado.log.splice(Number(li.dataset.log), 1);
  salvar(); render();
  toast('Leitura desfeita');
});

$('#busca').addEventListener('input', renderItens);
$('#filtros').addEventListener('click', (e) => {
  const c = e.target.closest('.chip');
  if (!c) return;
  filtroAtual = c.dataset.filtro;
  $$('.chip').forEach((x) => x.classList.toggle('ativo', x === c));
  renderItens();
});

// ---------- Scanner pela câmera ----------
// Usa a API nativa BarcodeDetector (Android/Chrome) e cai para ZXing (iOS/Safari, Firefox).
let stream = null, rodando = false, detector = null, zx = null, canvas, ctx;
let ultimaLeitura = { codigo: null, ts: 0 };
const FORMATOS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code', 'data_matrix'];

function carregarScript(src) {
  return new Promise((ok, erro) => {
    if (window.ZXing) return ok();
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = erro;
    document.head.appendChild(s);
  });
}

async function prepararDecodificador() {
  if (detector || zx) return;
  if ('BarcodeDetector' in window) {
    try {
      const suportados = await BarcodeDetector.getSupportedFormats();
      const formats = FORMATOS.filter((f) => suportados.includes(f));
      if (formats.length) { detector = new BarcodeDetector({ formats }); return; }
    } catch { /* cai para ZXing */ }
  }
  await carregarScript('vendor/zxing.min.js');
  const Z = window.ZXing;
  const hints = new Map();
  hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [
    Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E,
    Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.ITF, Z.BarcodeFormat.CODABAR,
    Z.BarcodeFormat.QR_CODE, Z.BarcodeFormat.DATA_MATRIX,
  ]);
  hints.set(Z.DecodeHintType.TRY_HARDER, true);
  zx = new Z.MultiFormatReader();
  zx.setHints(hints);
}

async function abrirScanner() {
  if (!navigator.mediaDevices?.getUserMedia) {
    return toast('Câmera indisponível. Use HTTPS (ou localhost) e um navegador atual.', true);
  }
  try {
    await prepararDecodificador();
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    });
  } catch (err) {
    return toast(err?.name === 'NotAllowedError' ? 'Permissão da câmera negada' : 'Não foi possível abrir a câmera', true);
  }
  const video = $('#video');
  video.srcObject = stream;
  await video.play().catch(() => {});
  $('#scanner').hidden = false;
  $('#btn-scan').hidden = true;
  const track = stream.getVideoTracks()[0];
  $('#btn-lanterna').hidden = !track.getCapabilities?.().torch;
  rodando = true;
  loop();
}

function fecharScanner() {
  rodando = false;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  $('#scanner').hidden = true;
  $('#btn-scan').hidden = false;
}

async function decodificar(video) {
  if (detector) {
    const r = await detector.detect(video);
    return r[0]?.rawValue ?? null;
  }
  // ZXing: recorta a faixa central (onde fica a mira) para acelerar.
  const w = video.videoWidth, h = video.videoHeight;
  if (!w) return null;
  const cw = Math.round(w * 0.8), ch = Math.round(h * 0.5);
  canvas ??= document.createElement('canvas');
  ctx ??= canvas.getContext('2d', { willReadFrequently: true });
  canvas.width = cw; canvas.height = ch;
  ctx.drawImage(video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, cw, ch);
  const Z = window.ZXing;
  try {
    const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
    return zx.decodeWithState(bmp).getText();
  } catch { return null; } finally { zx.reset(); }
}

async function loop() {
  const video = $('#video');
  while (rodando) {
    let codigo = null;
    try { codigo = await decodificar(video); } catch { /* frame ruim */ }
    const agora = Date.now();
    if (codigo && !(codigo === ultimaLeitura.codigo && agora - ultimaLeitura.ts < 1500)) {
      ultimaLeitura = { codigo, ts: agora };
      $('#scanner').classList.add('lido');
      setTimeout(() => $('#scanner').classList.remove('lido'), 250);
      registrar(codigo, parseFloat(String($('#input-qtd').value).replace(',', '.')));
      if (!opcoes.continuo) { fecharScanner(); break; }
    } else if (codigo) {
      ultimaLeitura.ts = agora; // mesmo código ainda na frente da câmera
    }
    await new Promise((r) => setTimeout(r, detector ? 120 : 200));
  }
}

$('#btn-scan').addEventListener('click', abrirScanner);
$('#btn-fechar-scanner').addEventListener('click', fecharScanner);
let lanterna = false;
$('#btn-lanterna').addEventListener('click', async () => {
  const track = stream?.getVideoTracks()[0];
  if (!track) return;
  lanterna = !lanterna;
  try { await track.applyConstraints({ advanced: [{ torch: lanterna }] }); } catch { toast('Lanterna indisponível', true); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) fecharScanner(); });

// ---------- Importação CSV ----------
function parseCSV(texto) {
  texto = texto.replace(/^﻿/, '');
  const primeira = texto.split(/\r?\n/, 1)[0];
  const sep = [';', '\t', ','].reduce((a, b) => (primeira.split(b).length > primeira.split(a).length ? b : a));
  const linhas = [];
  let campo = '', linha = [], aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      linha.push(campo); linhas.push(linha); linha = []; campo = '';
    } else campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.filter((l) => l.some((v) => v.trim()));
}

const num = (v) => {
  let s = String(v ?? '').trim();
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, ''); // 1.234,5
  return parseFloat(s.replace(',', '.'));
};

function importar(linhas, nome) {
  if (!linhas.length) throw new Error('Arquivo vazio');
  const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  let col = { codigo: 0, descricao: 1, esperado: 2 };
  const cab = linhas[0].map(norm);
  const acha = (nomes) => cab.findIndex((h) => nomes.includes(h));
  const temCab = !Number.isFinite(num(linhas[0][2])) || acha(['codigo', 'ean', 'sku', 'cod']) >= 0;
  if (temCab) {
    const c = acha(['codigo', 'cod', 'ean', 'sku', 'gtin', 'codigo de barras', 'barras']);
    const d = acha(['descricao', 'produto', 'nome', 'item', 'desc']);
    const q = acha(['esperado', 'quantidade', 'qtd', 'qtde', 'saldo', 'estoque']);
    col = { codigo: c >= 0 ? c : 0, descricao: d >= 0 ? d : 1, esperado: q >= 0 ? q : 2 };
    linhas = linhas.slice(1);
  }
  const novo = { ...estadoVazio(), nome, criadoEm: Date.now() };
  for (const l of linhas) {
    const codigo = String(l[col.codigo] ?? '').trim();
    if (!codigo) continue;
    const esperado = num(l[col.esperado]);
    if (novo.itens[codigo]) { novo.itens[codigo].esperado += Number.isFinite(esperado) ? esperado : 0; continue; }
    novo.itens[codigo] = {
      codigo, descricao: String(l[col.descricao] ?? '').trim() || codigo,
      esperado: Number.isFinite(esperado) ? esperado : 0, contado: 0,
    };
    novo.ordem.push(codigo);
  }
  if (!novo.ordem.length) throw new Error('Nenhum item válido encontrado');
  estado = novo; ultimoCodigo = null;
  salvar(); render();
  toast(`${novo.ordem.length} itens importados`);
  irPara('contar');
}

function confirmarSubstituir() {
  const temContagem = estado.ordem.some((c) => estado.itens[c].contado > 0);
  return !temContagem || confirm('Já existe uma conferência com contagens. Substituir? (exporte antes se precisar)');
}

$('#input-csv').addEventListener('change', async (e) => {
  const arq = e.target.files[0];
  e.target.value = '';
  if (!arq || !confirmarSubstituir()) return;
  const buf = await arq.arrayBuffer();
  let texto = new TextDecoder('utf-8').decode(buf);
  if (texto.includes('�')) texto = new TextDecoder('windows-1252').decode(buf); // CSV do Excel BR
  try {
    importar(parseCSV(texto), $('#input-nome').value.trim() || arq.name.replace(/\.[^.]+$/, ''));
  } catch (err) { toast(err.message, true); }
});

$('#btn-exemplo').addEventListener('click', async () => {
  if (!confirmarSubstituir()) return;
  const texto = await (await fetch('exemplo.csv')).text();
  importar(parseCSV(texto), $('#input-nome').value.trim() || 'Inventário de exemplo');
});

// ---------- Exportação ----------
function gerarCSV() {
  const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const n = (v) => String(arred(v)).replace('.', ',');
  const linhas = [['codigo', 'descricao', 'esperado', 'contado', 'diferenca', 'status'].join(';')];
  for (const c of estado.ordem) {
    const i = estado.itens[c];
    linhas.push([q(i.codigo), q(i.descricao), n(i.esperado), n(i.contado), n(i.contado - i.esperado), ROTULO[statusItem(i)]].join(';'));
  }
  return '﻿' + linhas.join('\r\n');
}
function nomeArquivo() {
  const base = (estado.nome || 'inventario').normalize('NFD').replace(/[^\w-]+/g, '_');
  return `${base}_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
}
$('#btn-exportar').addEventListener('click', () => {
  if (!estado.ordem.length) return toast('Nada para exportar', true);
  const url = URL.createObjectURL(new Blob([gerarCSV()], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: nomeArquivo() });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
const podeCompartilhar = () => {
  try { return navigator.canShare?.({ files: [new File(['x'], 'x.csv', { type: 'text/csv' })] }); } catch { return false; }
};
$('#btn-compartilhar').hidden = !podeCompartilhar();
$('#btn-compartilhar').addEventListener('click', async () => {
  const file = new File([gerarCSV()], nomeArquivo(), { type: 'text/csv' });
  try { await navigator.share({ files: [file], title: estado.nome || 'Inventário' }); } catch { /* cancelado */ }
});

// ---------- Ajustes ----------
for (const k of ['som', 'vibrar', 'continuo']) {
  const el = $(`#opt-${k}`);
  el.checked = opcoes[k];
  el.addEventListener('change', () => { opcoes[k] = el.checked; localStorage.setItem(CHAVE_OPC, JSON.stringify(opcoes)); });
}
$('#input-nome').value = estado.nome;
$('#input-nome').addEventListener('change', (e) => { estado.nome = e.target.value.trim(); salvar(); render(); });

$('#btn-zerar-contagem').addEventListener('click', () => {
  if (!confirm('Zerar todas as contagens? Itens não cadastrados serão removidos.')) return;
  for (const c of estado.ordem) if (estado.itens[c].novo) delete estado.itens[c];
  estado.ordem = estado.ordem.filter((c) => estado.itens[c]);
  estado.ordem.forEach((c) => { estado.itens[c].contado = 0; });
  estado.log = []; ultimoCodigo = null;
  salvar(); render(); toast('Contagens zeradas');
});
$('#btn-apagar').addEventListener('click', () => {
  if (!confirm('Apagar lista e contagens deste aparelho?')) return;
  estado = estadoVazio(); ultimoCodigo = null; $('#input-nome').value = '';
  salvar(); render(); toast('Tudo apagado');
});

// ---------- Rede / PWA ----------
function statusRede() {
  const el = $('#status-rede');
  el.textContent = navigator.onLine ? 'online' : 'offline';
  el.classList.toggle('off', !navigator.onLine);
}
addEventListener('online', statusRede);
addEventListener('offline', statusRede);
statusRede();
$('#versao').textContent = `Versão ${VERSAO_APP} · dados salvos apenas neste aparelho`;

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW não registrado', e));
}
navigator.storage?.persist?.(); // evita que o navegador apague os dados

render();
