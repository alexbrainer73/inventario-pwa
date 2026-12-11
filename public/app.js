// Conferência de Inventário — PWA (JavaScript puro, sem build)
//
// Modelo: cada leitura é um REGISTRO { quem, quando, onde, lote, validade, qtd, contagem }.
// As quantidades de cada item são sempre a soma dos registros, o que permite
// contagem por local, vários conferentes, 2ª contagem e juntar arquivos de outros aparelhos.
const VERSAO_APP = '2.0.0';
const CHAVE = 'inventario:estado';
const CHAVE_OPC = 'inventario:opcoes';
const CHAVE_CTX = 'inventario:contexto';
const DESC_PADRAO = 'Item não cadastrado';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const arred = (n) => Math.round(n * 1000) / 1000;
const fmt = (n) => arred(n).toLocaleString('pt-BR');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtData = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
const fmtHora = (ts) => new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// ---------- Persistência ----------
function ler(chave) {
  try { return JSON.parse(localStorage.getItem(chave)); } catch { return null; }
}
const estadoVazio = () => ({
  v: 2, id: uid(), nome: '', criadoEm: Date.now(),
  itens: {}, ordem: [], registros: [], removidos: [], recontagem: null,
});

// Converte dados da versão 1 (contagem guardada direto no item) para registros.
function migrar(e) {
  if (!e) return estadoVazio();
  if (e.v === 2) return { ...estadoVazio(), ...e };
  const novo = { ...estadoVazio(), nome: e.nome || '', criadoEm: e.criadoEm || Date.now() };
  for (const c of e.ordem || []) {
    const i = e.itens[c];
    novo.itens[c] = { codigo: c, descricao: i.descricao, esperado: i.esperado, ...(i.novo && { novo: true }) };
    novo.ordem.push(c);
    if (i.contado > 0) {
      novo.registros.push({ id: uid(), codigo: c, qtd: i.contado, ts: novo.criadoEm, conferente: '(versão anterior)',
        aparelho: '', local: '', lote: '', validade: '', rodada: 1, tipo: 'leitura' });
    }
  }
  return novo;
}

let estado = migrar(ler(CHAVE));
const precisaGravarMigracao = ler(CHAVE) && ler(CHAVE).v !== 2;
let opcoes = { som: true, vibrar: true, continuo: true, cega: true, conferente: '', aparelho: uid(), ...ler(CHAVE_OPC) };
let ctx = { local: '', lote: '', validade: '', ...ler(CHAVE_CTX) };
let revelado = false;       // "Revelar resultado" vale só nesta sessão
let ultimoCodigo = null;
let filtroAtual = 'todos';
let itemAberto = null;
let ultimoExtra = {};   // lote/validade da última etiqueta GS1
let retomarScanner = false;
const avisadosRecontagem = new Set();

let timerSalvar;
function salvar() {
  invalidar();
  clearTimeout(timerSalvar);
  timerSalvar = setTimeout(gravar, 150);
}
function gravar() {
  try { localStorage.setItem(CHAVE, JSON.stringify(estado)); }
  catch { toast('Não foi possível salvar (armazenamento cheio?)', true); }
}
const salvarOpcoes = () => localStorage.setItem(CHAVE_OPC, JSON.stringify(opcoes));
const salvarCtx = () => localStorage.setItem(CHAVE_CTX, JSON.stringify(ctx));
salvarOpcoes();
if (precisaGravarMigracao) gravar();
addEventListener('pagehide', gravar);

// Fotos ficam no IndexedDB (localStorage é pequeno demais para imagens).
const fotos = (() => {
  let conexao;
  const db = () => (conexao ??= new Promise((ok, erro) => {
    const r = indexedDB.open('inventario-fotos', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('fotos');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => erro(r.error);
  }));
  const tx = async (modo, fn) => {
    const d = await db();
    return new Promise((ok, erro) => {
      const t = d.transaction('fotos', modo);
      const req = fn(t.objectStore('fotos'));
      t.oncomplete = () => ok(req?.result);
      t.onerror = () => erro(t.error);
    });
  };
  return {
    get: (id) => tx('readonly', (s) => s.get(id)),
    put: (id, v) => tx('readwrite', (s) => { s.put(v, id); }),
    del: (id) => tx('readwrite', (s) => { s.delete(id); }),
    limpar: () => tx('readwrite', (s) => { s.clear(); }),
  };
})();

// ---------- Agregação dos registros ----------
const AG0 = { c1: 0, c2: 0, n1: 0, n2: 0, conf1: new Set(), conf2: new Set(), ult: 0 };
let cacheAg = null, recSet = new Set();
function invalidar() {
  cacheAg = null;
  recSet = new Set(estado.recontagem?.codigos || []);
}
invalidar();
function ag() {
  if (cacheAg) return cacheAg;
  const m = new Map();
  for (const r of estado.registros) {
    let a = m.get(r.codigo);
    if (!a) m.set(r.codigo, (a = { c1: 0, c2: 0, n1: 0, n2: 0, conf1: new Set(), conf2: new Set(), ult: 0 }));
    if (r.rodada === 2) { a.c2 += r.qtd; a.n2++; a.conf2.add(r.conferente); }
    else { a.c1 += r.qtd; a.n1++; a.conf1.add(r.conferente); }
    a.ult = Math.max(a.ult, r.ts);
  }
  return (cacheAg = m);
}
const agDe = (c) => ag().get(c) || AG0;
const recontagemAtiva = () => !!estado.recontagem && !estado.recontagem.fim;
// Em qual contagem uma nova leitura deste item entra
const rodadaPara = (c) => (recontagemAtiva() && recSet.has(c) ? 2 : 1);
// Qual contagem vale como resultado final do item
const rodadaFinal = (c) => (recSet.has(c) && agDe(c).n2 ? 2 : 1);
const contado = (i) => { const a = agDe(i.codigo); return arred(Math.max(0, rodadaFinal(i.codigo) === 2 ? a.c2 : a.c1)); };

function statusItem(i) {
  const a = agDe(i.codigo);
  if (recontagemAtiva() && recSet.has(i.codigo) && !a.n2) return 'recontar';
  if (i.novo) return 'novo';
  const c = contado(i);
  if (c === 0 && i.esperado > 0) return 'pendente';
  if (c === i.esperado) return 'ok';
  return c < i.esperado ? 'falta' : 'sobra';
}
const cegoAtivo = () => opcoes.cega && !revelado;
// Status que pode ser mostrado sem revelar o esperado
function statusVisivel(i) {
  const s = statusItem(i);
  if (!cegoAtivo() || s === 'recontar' || s === 'novo') return s;
  const a = agDe(i.codigo);
  return a.n1 || a.n2 ? 'contado' : 'naocontado';
}
const ROTULO = { ok: 'OK', falta: 'Falta', sobra: 'Sobra', pendente: 'Pendente', novo: 'Não cadastrado',
  recontar: 'Recontar', contado: 'Contado', naocontado: 'Não contado' };
const DIVERGENTES = new Set(['falta', 'sobra', 'pendente', 'novo']);

// ---------- Leitura de códigos ----------
// GS1 (DataMatrix / GS1-128): 01=GTIN, 17=validade AAMMDD, 10=lote
function parseGS1(bruto) {
  let s = bruto.replace(/^\][A-Za-z]\d/, '');
  if (!/^01\d{14}/.test(s)) return null;
  const fixos = { '01': 14, 11: 6, 13: 6, 15: 6, 17: 6 };
  const r = {};
  while (s.length >= 2) {
    const ai = s.slice(0, 2);
    if (fixos[ai]) {
      const v = s.slice(2, 2 + fixos[ai]);
      if (ai === '01') r.gtin = v;
      if (ai === '17' && /^\d{6}$/.test(v)) {
        const [a, m, d] = [v.slice(0, 2), v.slice(2, 4), v.slice(4, 6)];
        const dia = d === '00' ? new Date(2000 + +a, +m, 0).getDate() : +d;
        r.validade = `20${a}-${m}-${String(dia).padStart(2, '0')}`;
      }
      s = s.slice(2 + fixos[ai]).replace(/^\x1d/, '');
    } else if (ai === '10' || ai === '21') {
      const fim = s.indexOf('\x1d', 2);
      const v = fim < 0 ? s.slice(2) : s.slice(2, fim);
      if (ai === '10') r.lote = v;
      s = fim < 0 ? '' : s.slice(fim + 1);
    } else break;
  }
  return r.gtin ? r : null;
}
// Acha o item mesmo com/sem zero à esquerda (GTIN-14 x EAN-13 etc.)
function acharCodigo(c) {
  const candidatos = [c, c.replace(/^0+/, '')];
  if (c.length === 14 && c[0] === '0') candidatos.push(c.slice(1));
  if (c.length === 13) candidatos.push('0' + c);
  const achado = candidatos.find((x) => estado.itens[x]);
  if (achado) return achado;
  return c.length === 14 && c[0] === '0' ? c.slice(1) : c;
}

function exigirConferente() {
  if (opcoes.conferente) return true;
  const nome = prompt('Quem está contando? Digite seu nome — ele fica registrado em cada leitura.');
  if (!nome?.trim()) { toast('Informe seu nome para contar', true); return false; }
  opcoes.conferente = nome.trim();
  salvarOpcoes();
  render();
  return true;
}

// extra: lote/validade lidos de etiqueta GS1 valem só para esta leitura
function addRegistro(codigo, qtd, tipo, extra = {}) {
  estado.registros.push({
    id: `${opcoes.aparelho}-${uid()}`, codigo, qtd: arred(qtd), ts: Date.now(),
    conferente: opcoes.conferente, aparelho: opcoes.aparelho,
    local: ctx.local, lote: extra.lote ?? ctx.lote, validade: extra.validade ?? ctx.validade,
    rodada: rodadaPara(codigo), tipo,
  });
  invalidar();
}

function registrar(bruto, qtd) {
  let codigo = String(bruto).trim();
  if (!codigo || !exigirConferente()) return;

  const loc = codigo.match(/^(?:LOC|END)[:\-](.+)$/i);
  if (loc) {
    ctx.local = loc[1].trim(); salvarCtx(); renderCtx();
    feedback('ok'); toast(`📍 Local: ${ctx.local}`);
    return;
  }
  const gs1 = parseGS1(codigo);
  let extra = {};
  if (gs1) {
    codigo = acharCodigo(gs1.gtin);
    if (gs1.lote !== undefined || gs1.validade) extra = { lote: gs1.lote ?? '', validade: gs1.validade ?? '' };
  } else codigo = acharCodigo(codigo);
  if (!Number.isFinite(qtd) || qtd === 0) qtd = 1;

  let item = estado.itens[codigo];
  const desconhecido = !item;
  if (!item) {
    item = estado.itens[codigo] = { codigo, descricao: DESC_PADRAO, esperado: 0, novo: true };
    estado.ordem.push(codigo);
  }
  if (rodadaPara(codigo) === 2 && agDe(codigo).conf1.has(opcoes.conferente) && !avisadosRecontagem.has(codigo)) {
    avisadosRecontagem.add(codigo);
    setTimeout(() => toast('Você fez a 1ª contagem deste item. Se possível, peça para outra pessoa recontar.', true), 50);
  }
  addRegistro(codigo, qtd, 'leitura', extra);
  ultimoCodigo = codigo;
  ultimoExtra = extra;
  feedback(item.novo ? 'erro' : 'ok');
  salvar();
  render();
  if (desconhecido) abrirNovoItem(codigo);
}

// Quantidade do item no contexto atual (local + lote + validade), na contagem em andamento
const ctxDe = (codigo) => (codigo === ultimoCodigo ? { ...ctx, ...ultimoExtra } : ctx);
const qtdNoContexto = (codigo) => { const c = ctxDe(codigo); return arred(estado.registros.filter((r) => r.codigo === codigo && r.rodada === rodadaPara(codigo)
  && r.local === c.local && r.lote === c.lote && r.validade === c.validade).reduce((s, r) => s + r.qtd, 0)); };

function definirNoContexto(codigo, valor) {
  if (!Number.isFinite(valor) || valor < 0) return toast('Quantidade inválida', true);
  if (!exigirConferente()) return;
  const delta = arred(valor - qtdNoContexto(codigo));
  // Na 2ª contagem, "0" também é uma contagem válida e precisa ficar registrado
  const confirmaZero = delta === 0 && rodadaPara(codigo) === 2 && !agDe(codigo).n2;
  if (delta === 0 && !confirmaZero) return;
  const c = ctxDe(codigo);
  if (codigo !== ultimoCodigo) ultimoExtra = {};
  addRegistro(codigo, delta, 'ajuste', { lote: c.lote, validade: c.validade });
  ultimoCodigo = codigo;
  salvar();
  render();
}

function removerRegistro(id) {
  estado.registros = estado.registros.filter((r) => r.id !== id);
  estado.removidos.push(id);
  salvar();
  render();
}

// ---------- Feedback ----------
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
  timerToast = setTimeout(() => t.classList.remove('show'), erro ? 3500 : 2200);
}

// ---------- Renderização ----------
const itensLista = () => estado.ordem.map((c) => estado.itens[c]).filter(Boolean);
const textoCtx = (r) => [`📍 ${r.local || 'sem local'}`, r.lote && `Lote ${r.lote}`, r.validade && `Val. ${fmtData(r.validade)}`]
  .filter(Boolean).join(' · ');

function liItem(i) {
  const s = statusVisivel(i);
  const c = contado(i);
  const dif = arred(c - i.esperado);
  const aberto = !cegoAtivo();
  return `<li class="clicavel" data-codigo="${esc(i.codigo)}">
    <div class="info"><strong>${i.fotoId ? '📷 ' : ''}${esc(i.descricao)}</strong>
      <small>${esc(i.codigo)} · <span class="badge ${s}">${ROTULO[s]}</span></small></div>
    <div class="num"><b>${s === 'recontar' ? '–' : fmt(c)}</b>${aberto ? `<small class="muted"> / ${fmt(i.esperado)}</small>` : ''}
      ${aberto && dif !== 0 && !['pendente', 'recontar'].includes(s) ? `<br><small class="dif ${dif < 0 ? 'neg' : 'pos'}">${dif > 0 ? '+' : ''}${fmt(dif)}</small>` : ''}</div>
  </li>`;
}

function renderCtx() {
  $('#ctx-conferente').textContent = opcoes.conferente || 'Quem está contando?';
  $('#btn-conferente').classList.toggle('alerta', !opcoes.conferente);
  if (document.activeElement !== $('#ctx-local')) $('#ctx-local').value = ctx.local;
  if (document.activeElement !== $('#ctx-lote')) $('#ctx-lote').value = ctx.lote;
  $('#ctx-validade').value = ctx.validade;
  $('#ctx-lote-resumo').textContent = [ctx.lote && `· ${ctx.lote}`, ctx.validade && fmtData(ctx.validade)].filter(Boolean).join(' · ');
  $('#ctx-rodada').textContent = recontagemAtiva() ? '2ª contagem' : '1ª contagem';
  $('#ctx-rodada').className = `pill ${recontagemAtiva() ? 'aviso' : 'neutro'}`;
  const locais = new Set(estado.registros.map((r) => r.local).filter(Boolean));
  $('#lista-locais').innerHTML = [...locais].sort().map((l) => `<option value="${esc(l)}">`).join('');
  $('#input-conferente').value = opcoes.conferente;
}

function render() {
  const lista = itensLista();
  const cadastrados = lista.filter((i) => !i.novo);
  const unidades = lista.reduce((s, i) => s + contado(i), 0);
  $('#titulo').textContent = estado.nome || 'Inventário';
  $('#subtitulo').textContent = lista.length
    ? `${cadastrados.length} itens · ${fmt(unidades)} unidades contadas`
    : 'Nenhuma lista carregada — vá em Ajustes';
  renderCtx();

  // Progresso (na 2ª contagem mostra o andamento da recontagem)
  let pct, rotulo, detalhe;
  if (recontagemAtiva()) {
    const total = recSet.size;
    const feitos = [...recSet].filter((c) => agDe(c).n2).length;
    pct = total ? Math.round((feitos / total) * 100) : 100;
    rotulo = '2ª contagem';
    detalhe = `${feitos} de ${total} itens recontados. Veja a lista em Itens → Recontar.`;
    $('#banner-recontagem').hidden = false;
    $('#banner-recontagem').innerHTML = `🔁 <b>2ª contagem em andamento</b> · ${feitos}/${total} itens. De preferência, quem reconta não deve ser quem contou na 1ª vez.`;
  } else {
    const conferidos = cadastrados.filter((i) => agDe(i.codigo).n1 || agDe(i.codigo).n2).length;
    pct = cadastrados.length ? Math.round((conferidos / cadastrados.length) * 100) : 0;
    rotulo = 'Progresso';
    const novos = lista.length - cadastrados.length;
    detalhe = cadastrados.length
      ? `${conferidos} de ${cadastrados.length} itens com contagem${novos ? ` · ${novos} fora da lista` : ''}`
      : 'Sem lista? Dá para contar mesmo assim: os itens entram como “não cadastrado”.';
    $('#banner-recontagem').hidden = true;
  }
  $('#progresso-rotulo').textContent = rotulo;
  $('#progresso-pct').textContent = `${pct}%`;
  $('#progresso-barra').style.width = `${pct}%`;
  $('#progresso-detalhe').textContent = detalhe;

  // Último lido
  const u = ultimoCodigo && estado.itens[ultimoCodigo];
  $('#ultimo').hidden = !u;
  if (u) {
    const s = statusVisivel(u);
    const noCtx = qtdNoContexto(u.codigo);
    const a = agDe(u.codigo);
    const totalRodada = arred(rodadaPara(u.codigo) === 2 ? a.c2 : a.c1);
    $('#ultimo').className = `card ultimo ${s}`;
    $('#ultimo-badge').className = `badge ${s}`;
    $('#ultimo-badge').textContent = ROTULO[s];
    $('#ultimo-codigo').textContent = u.codigo;
    $('#ultimo-desc').textContent = u.descricao;
    $('#ultimo-ctx').textContent = textoCtx(ctxDe(u.codigo));
    $('#ultimo-contado').textContent = fmt(noCtx);
    $('#ultimo-sub').innerHTML = `neste local${ctxDe(u.codigo).lote || ctxDe(u.codigo).validade ? '/lote' : ''}<br>`
      + `total ${fmt(totalRodada)}${cegoAtivo() ? '' : ` de ${fmt(u.esperado)}`}`;
  }

  // Últimas leituras
  const ultimos = estado.registros.slice(-15).reverse();
  $('#lista-log').innerHTML = ultimos.map((r) => {
    const i = estado.itens[r.codigo];
    return `<li class="clicavel" data-reg="${esc(r.id)}">
      <div class="info"><strong>${esc(i?.descricao ?? r.codigo)}</strong>
      <small>${new Date(r.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · ${esc(r.conferente)} · ${esc(textoCtx(r))}${r.rodada === 2 ? ' · 2ª' : ''}${r.tipo === 'ajuste' ? ' · ajuste' : ''}</small></div>
      <div class="num"><b>${r.qtd > 0 ? '+' : ''}${fmt(r.qtd)}</b></div></li>`;
  }).join('') || '<li class="vazio">Nenhuma leitura ainda</li>';

  renderItens();
  renderResumo();
  if (itemAberto) renderDialogo();
}

function filtrosDisponiveis() {
  const f = cegoAtivo()
    ? [['todos', 'Todos'], ['naocontado', 'Não contados'], ['contado', 'Contados']]
    : [['todos', 'Todos'], ['pendente', 'Pendentes'], ['ok', 'OK'], ['falta', 'Falta'], ['sobra', 'Sobra']];
  if (recontagemAtiva()) f.splice(1, 0, ['recontar', 'Recontar']);
  if (itensLista().some((i) => i.novo)) f.push(['novo', 'Fora da lista']);
  return f;
}

function renderItens() {
  const filtros = filtrosDisponiveis();
  if (!filtros.some(([k]) => k === filtroAtual)) filtroAtual = 'todos';
  $('#filtros').innerHTML = filtros.map(([k, r]) => `<button class="chip ${k === filtroAtual ? 'ativo' : ''}" data-filtro="${k}">${r}</button>`).join('');
  const termo = $('#busca').value.trim().toLowerCase();
  const lista = itensLista().filter((i) => {
    if (filtroAtual !== 'todos' && statusVisivel(i) !== filtroAtual) return false;
    return !termo || i.codigo.toLowerCase().includes(termo) || i.descricao.toLowerCase().includes(termo);
  });
  const LIM = 300;
  $('#lista-itens').innerHTML = lista.slice(0, LIM).map(liItem).join('')
    + (lista.length > LIM ? `<li class="vazio">+${lista.length - LIM} itens — refine a busca</li>` : '')
    || '<li class="vazio">Nenhum item</li>';
}

function renderResumo() {
  const lista = itensLista();
  const cego = cegoAtivo();
  $('#resumo-cego').hidden = !cego;
  $('#kpis').hidden = cego;
  $('#card-div').hidden = cego;
  $('#btn-ocultar').hidden = !(opcoes.cega && revelado);

  const t = { itens: 0, ok: 0, falta: 0, sobra: 0, recontar: 0, esperado: 0, contado: 0 };
  for (const i of lista) {
    const s = statusItem(i);
    if (!i.novo) { t.itens++; t.esperado += i.esperado; }
    t.contado += contado(i);
    if (s === 'ok') t.ok++;
    else if (s === 'falta' || s === 'pendente') t.falta++;
    else if (s === 'sobra' || s === 'novo') t.sobra++;
    else if (s === 'recontar') t.recontar++;
  }
  if (!cego) {
    const kpi = (v, r, cls = '') => `<div class="kpi ${cls}"><b>${v}</b><span>${r}</span></div>`;
    $('#kpis').innerHTML = kpi(t.itens, 'itens na lista') + kpi(t.ok, 'itens OK', 'ok')
      + kpi(t.falta, 'itens com falta', 'falta') + kpi(t.sobra, 'com sobra ou fora da lista', 'sobra')
      + kpi(fmt(t.esperado), 'unidades esperadas') + kpi(fmt(t.contado), 'unidades contadas')
      + (t.recontar ? kpi(t.recontar, 'aguardando 2ª contagem', 'recontar') : '');
    const div = lista.filter((i) => statusItem(i) !== 'ok')
      .sort((a, b) => Math.abs(contado(b) - b.esperado) - Math.abs(contado(a) - a.esperado));
    $('#lista-div').innerHTML = div.slice(0, 200).map(liItem).join('') || '<li class="vazio">Nenhuma divergência 🎉</li>';
  }

  // 2ª contagem
  const rc = estado.recontagem;
  let html = '<h3>🔁 2ª contagem das divergências</h3>';
  if (!rc) {
    const n = lista.filter((i) => DIVERGENTES.has(statusItem(i))).length;
    html += `<p class="muted">${n ? `<b>${n}</b> ${n === 1 ? 'item tem' : 'itens têm'} falta, sobra ou ${n === 1 ? 'está' : 'estão'} fora da lista.` : 'Nenhuma divergência para recontar.'}
      Eles voltam para uma nova contagem, de preferência por outra pessoa. A 1ª contagem fica guardada.</p>
      <button id="btn-iniciar-rec" class="btn btn-primario" ${n ? '' : 'disabled'}>Iniciar 2ª contagem${n ? ` (${n})` : ''}</button>`;
  } else {
    const feitos = rc.codigos.filter((c) => agDe(c).n2).length;
    html += `<p class="muted">Iniciada em ${fmtHora(rc.inicio)} por ${esc(rc.por || '—')} · ${feitos} de ${rc.codigos.length} itens recontados${rc.fim ? ` · encerrada em ${fmtHora(rc.fim)}` : ''}.</p>`
      + (rc.fim ? '' : `<p class="muted dica">Itens não recontados mantêm o resultado da 1ª contagem.</p>
        <button id="btn-encerrar-rec" class="btn">Encerrar 2ª contagem</button>`);
  }
  $('#card-recontagem').innerHTML = html;

  // Por local (somente os registros que valem para o resultado)
  const porLocal = new Map();
  for (const r of estado.registros) {
    if (r.rodada !== rodadaFinal(r.codigo)) continue;
    const k = r.local || '(sem local)';
    let l = porLocal.get(k);
    if (!l) porLocal.set(k, (l = { un: 0, itens: new Set(), conf: new Set() }));
    l.un += r.qtd; l.itens.add(r.codigo); l.conf.add(r.conferente);
  }
  $('#lista-por-local').innerHTML = [...porLocal].sort(([a], [b]) => a.localeCompare(b, 'pt-BR', { numeric: true }))
    .map(([k, l]) => `<li><div class="info"><strong>📍 ${esc(k)}</strong><small>${l.itens.size} itens · ${esc([...l.conf].join(', '))}</small></div>
      <div class="num"><b>${fmt(l.un)}</b><small class="muted"> un.</small></div></li>`).join('')
    || '<li class="vazio">Nenhuma leitura ainda</li>';
}

// ---------- Diálogo do item (detalhes, histórico, item fora da lista) ----------
async function abrirItem(codigo, { foco } = {}) {
  if (!estado.itens[codigo]) return;
  itemAberto = codigo;
  await renderDialogo();
  const dlg = $('#dlg-item');
  if (!dlg.open) dlg.showModal();
  if (foco) $(foco)?.focus();
}

function abrirNovoItem(codigo) {
  if (rodando) { retomarScanner = opcoes.continuo; fecharScanner(); }
  abrirItem(codigo, { foco: '#dlg-desc' });
}

async function renderDialogo() {
  const codigo = itemAberto;
  const i = estado.itens[codigo];
  if (!i) return $('#dlg-item').close();
  const cego = cegoAtivo();
  const a = agDe(codigo);
  const s = statusVisivel(i);
  const rodAtual = rodadaPara(codigo);
  // Na contagem cega, quem reconta não vê a 1ª contagem
  const rodVisivel = cego ? rodAtual : rodadaFinal(codigo);
  const regs = estado.registros.filter((r) => r.codigo === codigo && (!cego || r.rodada === rodVisivel)).reverse();

  const grupos = new Map();
  for (const r of regs) {
    if (r.rodada !== rodVisivel) continue;
    const k = `${r.local}|${r.lote}|${r.validade}`;
    const g = grupos.get(k) ?? { local: r.local, lote: r.lote, validade: r.validade, qtd: 0 };
    g.qtd += r.qtd; grupos.set(k, g);
  }
  const hoje = new Date().toISOString().slice(0, 10);
  const em30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const marcaValidade = (v) => (!v ? '' : v < hoje ? ' <span class="badge falta">vencido</span>' : v <= em30 ? ' <span class="badge pendente">vence em breve</span>' : '');

  const foto = i.fotoId ? await fotos.get(i.fotoId).catch(() => null) : null;
  const numeros = cego
    ? `<div class="kpi"><b>${fmt(rodAtual === 2 ? a.c2 : a.c1)}</b><span>${rodAtual === 2 ? 'na 2ª contagem' : 'contados'}</span></div>`
    : `<div class="kpi"><b>${fmt(i.esperado)}</b><span>esperado</span></div>
       <div class="kpi"><b>${fmt(a.c1)}</b><span>1ª contagem${a.conf1.size ? ` · ${esc([...a.conf1].join(', '))}` : ''}</span></div>
       ${recSet.has(codigo) ? `<div class="kpi"><b>${a.n2 ? fmt(a.c2) : '–'}</b><span>2ª contagem${a.conf2.size ? ` · ${esc([...a.conf2].join(', '))}` : ''}</span></div>` : ''}
       <div class="kpi"><b class="dif ${contado(i) < i.esperado ? 'neg' : contado(i) > i.esperado ? 'pos' : ''}">${contado(i) - i.esperado > 0 ? '+' : ''}${fmt(contado(i) - i.esperado)}</b><span>diferença final</span></div>`;

  $('#dlg-conteudo').innerHTML = `
    <div class="dlg-topo">
      <span class="badge ${s}">${ROTULO[s]}</span>
      <button class="btn-fechar" data-acao="fechar" aria-label="Fechar">✕</button>
    </div>
    ${i.novo ? `
      <p class="aviso-novo">Código fora da lista. Descreva o item e tire uma foto para quem for conferir depois.</p>
      <label>Descrição
        <input id="dlg-desc" value="${i.descricao === DESC_PADRAO ? '' : esc(i.descricao)}" placeholder="Ex.: Biscoito recheado 140g, caixa azul" autocomplete="off">
      </label>
      <div class="foto-area">
        ${foto ? `<img src="${foto}" alt="Foto do item">` : '<div class="foto-vazia">Sem foto</div>'}
        <div class="foto-botoes">
          <label class="btn btn-arquivo">📷 ${foto ? 'Trocar foto' : 'Tirar foto'}
            <input id="dlg-foto" type="file" accept="image/*" capture="environment" hidden>
          </label>
          ${foto ? '<button class="btn btn-link" data-acao="remover-foto">Remover foto</button>' : ''}
        </div>
      </div>` : `<h2 id="dlg-titulo">${esc(i.descricao)}</h2>`}
    <p class="muted dica">${esc(codigo)}</p>
    <div class="grid-kpi">${numeros}</div>
    ${rodAtual === 2 && a.conf1.has(opcoes.conferente) ? '<p class="aviso-novo">Você fez a 1ª contagem deste item. De preferência, outra pessoa deve recontar.</p>' : ''}

    <div class="card interno">
      <label>Quantidade em <b>${esc(textoCtx(ctxDe(codigo)))}</b>${rodAtual === 2 ? ' (2ª contagem)' : ''}
        <div class="linha">
          <input id="dlg-qtd" type="number" inputmode="decimal" min="0" step="any" value="${qtdNoContexto(codigo)}">
          <button class="btn btn-primario" data-acao="salvar-qtd">Salvar</button>
        </div>
      </label>
      ${rodAtual === 2 && !a.n2 ? '<p class="muted dica">Não achou nenhum? Salve com 0 para registrar a recontagem.</p>' : ''}
    </div>

    <h3 class="sec-titulo">Por local, lote e validade${!cego && rodVisivel === 2 ? ' (2ª contagem)' : ''}</h3>
    <ul class="lista">${[...grupos.values()].filter((g) => g.qtd !== 0).map((g) => `<li><div class="info">
      <strong>📍 ${esc(g.local || 'sem local')}</strong>
      <small>${g.lote ? `Lote ${esc(g.lote)}` : 'sem lote'}${g.validade ? ` · Val. ${fmtData(g.validade)}` : ''}${marcaValidade(g.validade)}</small></div>
      <div class="num"><b>${fmt(g.qtd)}</b></div></li>`).join('') || '<li class="vazio">Nada contado</li>'}</ul>

    <h3 class="sec-titulo">Histórico (quem contou e quando)</h3>
    <ul class="lista">${regs.map((r) => `<li><div class="info">
      <strong>${esc(r.conferente)} · ${fmtHora(r.ts)}</strong>
      <small>${r.rodada === 2 ? '2ª contagem' : '1ª contagem'}${r.tipo === 'ajuste' ? ' · ajuste' : ''} · ${esc(textoCtx(r))}</small></div>
      <div class="num"><b>${r.qtd > 0 ? '+' : ''}${fmt(r.qtd)}</b>
      <button class="btn-mini" data-del="${esc(r.id)}" aria-label="Excluir registro">✕</button></div></li>`).join('') || '<li class="vazio">Sem registros</li>'}</ul>
    <button class="btn" data-acao="fechar">Fechar</button>`;
}

$('#dlg-item').addEventListener('click', async (e) => {
  if (e.target === $('#dlg-item')) return $('#dlg-item').close(); // toque fora
  const acao = e.target.closest('[data-acao]')?.dataset.acao;
  const del = e.target.closest('[data-del]')?.dataset.del;
  const i = estado.itens[itemAberto];
  if (acao === 'fechar') $('#dlg-item').close();
  if (acao === 'salvar-qtd') {
    definirNoContexto(itemAberto, parseFloat(String($('#dlg-qtd').value).replace(',', '.')));
    toast('Quantidade salva');
  }
  if (acao === 'remover-foto' && i?.fotoId) {
    await fotos.del(i.fotoId); delete i.fotoId; salvar(); render();
  }
  if (del && confirm('Excluir este registro de contagem?')) removerRegistro(del);
});
$('#dlg-item').addEventListener('change', async (e) => {
  const i = estado.itens[itemAberto];
  if (!i) return;
  if (e.target.id === 'dlg-desc') {
    i.descricao = e.target.value.trim() || DESC_PADRAO;
    salvar(); render();
  }
  if (e.target.id === 'dlg-foto' && e.target.files[0]) {
    try {
      const url = await reduzirImagem(e.target.files[0]);
      const id = i.fotoId || `${opcoes.aparelho}-${uid()}`;
      await fotos.put(id, url);
      i.fotoId = id;
      salvar(); render();
      toast('Foto salva');
    } catch { toast('Não foi possível salvar a foto', true); }
  }
});
$('#dlg-item').addEventListener('close', () => {
  const desc = $('#dlg-desc');
  const i = estado.itens[itemAberto];
  if (desc && i) { i.descricao = desc.value.trim() || DESC_PADRAO; salvar(); render(); }
  itemAberto = null;
  if (retomarScanner) { retomarScanner = false; abrirScanner(); }
});

async function reduzirImagem(arquivo, max = 900) {
  const bmp = await createImageBitmap(arquivo);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.7);
}

// ---------- Navegação e eventos da tela ----------
function irPara(tela) {
  $$('.tela').forEach((s) => s.classList.toggle('ativa', s.id === `tela-${tela}`));
  $$('.tabbar button').forEach((b) => b.classList.toggle('ativo', b.dataset.tela === tela));
  if (tela !== 'contar') fecharScanner();
  window.scrollTo(0, 0);
}
$$('.tabbar button').forEach((b) => b.addEventListener('click', () => irPara(b.dataset.tela)));

$('#form-manual').addEventListener('submit', (e) => {
  e.preventDefault();
  const cod = $('#input-codigo').value;
  if (!cod.trim()) return;
  registrar(cod, parseFloat(String($('#input-qtd').value).replace(',', '.')));
  $('#input-codigo').value = '';
  if (!itemAberto) $('#input-codigo').focus();
});

$$('[data-ajuste]').forEach((b) => b.addEventListener('click', () => {
  if (!ultimoCodigo) return;
  definirNoContexto(ultimoCodigo, Math.max(0, qtdNoContexto(ultimoCodigo) + Number(b.dataset.ajuste)));
}));
$('#btn-detalhes').addEventListener('click', () => ultimoCodigo && abrirItem(ultimoCodigo));

const aoClicarLista = (e) => {
  const li = e.target.closest('li[data-codigo]');
  if (li) abrirItem(li.dataset.codigo);
};
$('#lista-itens').addEventListener('click', aoClicarLista);
$('#lista-div').addEventListener('click', aoClicarLista);
$('#lista-log').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-reg]');
  const r = li && estado.registros.find((x) => x.id === li.dataset.reg);
  if (r) abrirItem(r.codigo);
});

$('#busca').addEventListener('input', renderItens);
$('#filtros').addEventListener('click', (e) => {
  const c = e.target.closest('.chip');
  if (!c) return;
  filtroAtual = c.dataset.filtro;
  renderItens();
});

// Contexto: conferente, local, lote, validade
$('#btn-conferente').addEventListener('click', () => {
  const nome = prompt('Quem está contando?', opcoes.conferente);
  if (nome === null) return;
  opcoes.conferente = nome.trim(); salvarOpcoes(); render();
});
$('#input-conferente').addEventListener('change', (e) => { opcoes.conferente = e.target.value.trim(); salvarOpcoes(); render(); });
for (const campo of ['local', 'lote', 'validade']) {
  $(`#ctx-${campo}`).addEventListener('change', (e) => { ctx[campo] = e.target.value.trim(); ultimoExtra = {}; salvarCtx(); render(); });
}
$('#ctx-limpar').addEventListener('click', () => { ctx.lote = ''; ctx.validade = ''; ultimoExtra = {}; salvarCtx(); render(); });
if (ctx.lote || ctx.validade) $('#ctx-lote-det').open = true;

// Resumo: contagem cega e 2ª contagem
$('#btn-revelar').addEventListener('click', () => {
  if (confirm('Revelar quantidades esperadas e divergências neste aparelho? Evite fazer isso no aparelho de quem está contando.')) { revelado = true; render(); }
});
$('#btn-ocultar').addEventListener('click', () => { revelado = false; render(); });
$('#card-recontagem').addEventListener('click', (e) => {
  if (e.target.id === 'btn-iniciar-rec') {
    const codigos = itensLista().filter((i) => DIVERGENTES.has(statusItem(i))).map((i) => i.codigo);
    if (!confirm(`Iniciar a 2ª contagem de ${codigos.length} itens? A 1ª contagem fica guardada. Depois, envie a conferência para a equipe (Ajustes).`)) return;
    estado.recontagem = { inicio: Date.now(), por: opcoes.conferente, codigos };
    salvar(); render();
    toast('2ª contagem iniciada');
  }
  if (e.target.id === 'btn-encerrar-rec' && confirm('Encerrar a 2ª contagem? Itens não recontados ficam com o resultado da 1ª.')) {
    estado.recontagem.fim = Date.now();
    salvar(); render();
  }
});

// ---------- Scanner pela câmera ----------
// API nativa BarcodeDetector (Android/Chrome) com alternativa ZXing (iPhone/Safari, Firefox).
let stream = null, rodando = false, detector = null, zx = null, canvas, ctx2d;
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
    } catch { /* usa ZXing */ }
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
  if (!exigirConferente()) return;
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
  ctx2d ??= canvas.getContext('2d', { willReadFrequently: true });
  canvas.width = cw; canvas.height = ch;
  ctx2d.drawImage(video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, cw, ch);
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
      if (!opcoes.continuo && rodando) { fecharScanner(); break; }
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
document.addEventListener('visibilitychange', () => { if (document.hidden && !itemAberto) fecharScanner(); });

// ---------- Importação da lista (CSV) ----------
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

async function importarLista(linhas, nome) {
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
  const novo = { ...estadoVazio(), nome };
  for (const l of linhas) {
    const codigo = String(l[col.codigo] ?? '').trim();
    if (!codigo) continue;
    const esperado = num(l[col.esperado]);
    if (novo.itens[codigo]) { novo.itens[codigo].esperado += Number.isFinite(esperado) ? esperado : 0; continue; }
    novo.itens[codigo] = { codigo, descricao: String(l[col.descricao] ?? '').trim() || codigo, esperado: Number.isFinite(esperado) ? esperado : 0 };
    novo.ordem.push(codigo);
  }
  if (!novo.ordem.length) throw new Error('Nenhum item válido encontrado');
  await fotos.limpar().catch(() => {});
  estado = novo; ultimoCodigo = null; revelado = false;
  salvar(); render();
  toast(`${novo.ordem.length} itens importados`);
  irPara('contar');
}

function confirmarSubstituir() {
  return !estado.registros.length || confirm('Já existe uma conferência com contagens. Substituir? (envie/exporte antes se precisar)');
}

$('#input-csv').addEventListener('change', async (e) => {
  const arq = e.target.files[0];
  e.target.value = '';
  if (!arq || !confirmarSubstituir()) return;
  const buf = await arq.arrayBuffer();
  let texto = new TextDecoder('utf-8').decode(buf);
  if (texto.includes('�')) texto = new TextDecoder('windows-1252').decode(buf); // CSV do Excel BR
  try {
    await importarLista(parseCSV(texto), $('#input-nome').value.trim() || arq.name.replace(/\.[^.]+$/, ''));
  } catch (err) { toast(err.message, true); }
});

$('#btn-exemplo').addEventListener('click', async () => {
  if (!confirmarSubstituir()) return;
  const texto = await (await fetch('exemplo.csv')).text();
  await importarLista(parseCSV(texto), $('#input-nome').value.trim() || 'Inventário de exemplo');
});

// ---------- Exportação ----------
const semAcento = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const nomeBase = () => semAcento(estado.nome || 'inventario').replace(/[^\w-]+/g, '_');
const carimbo = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const csvQ = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const csvN = (v) => String(arred(v)).replace('.', ',');

function baixarOuCompartilhar(conteudo, nome, tipo) {
  const arquivo = new File([conteudo], nome, { type: tipo });
  if (navigator.canShare?.({ files: [arquivo] }) && matchMedia('(pointer: coarse)').matches) {
    return navigator.share({ files: [arquivo], title: estado.nome || 'Inventário' }).catch(() => {});
  }
  const url = URL.createObjectURL(arquivo);
  const a = Object.assign(document.createElement('a'), { href: url, download: nome });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvResumo() {
  const linhas = [['codigo', 'descricao', 'esperado', 'contagem_1', 'conferentes_1', 'contagem_2', 'conferentes_2',
    'final', 'diferenca', 'status', 'fora_da_lista', 'tem_foto', 'ultima_leitura'].join(';')];
  for (const i of itensLista()) {
    const a = agDe(i.codigo);
    const c = contado(i);
    linhas.push([csvQ(i.codigo), csvQ(i.descricao), csvN(i.esperado), csvN(a.c1), csvQ([...a.conf1].join(', ')),
      recSet.has(i.codigo) && a.n2 ? csvN(a.c2) : '', csvQ([...a.conf2].join(', ')),
      csvN(c), csvN(c - i.esperado), ROTULO[statusItem(i)], i.novo ? 'sim' : 'nao', i.fotoId ? 'sim' : 'nao',
      a.ult ? new Date(a.ult).toLocaleString('pt-BR') : ''].join(';'));
  }
  return '﻿' + linhas.join('\r\n');
}
function csvRegistros() {
  const linhas = [['data_hora', 'contagem', 'conferente', 'local', 'codigo', 'descricao', 'lote', 'validade', 'quantidade', 'tipo'].join(';')];
  for (const r of estado.registros) {
    linhas.push([new Date(r.ts).toLocaleString('pt-BR'), r.rodada, csvQ(r.conferente), csvQ(r.local), csvQ(r.codigo),
      csvQ(estado.itens[r.codigo]?.descricao), csvQ(r.lote), fmtData(r.validade), csvN(r.qtd), r.tipo].join(';'));
  }
  return '﻿' + linhas.join('\r\n');
}
$('#btn-exportar').addEventListener('click', () => {
  if (!estado.ordem.length) return toast('Nada para exportar', true);
  if (cegoAtivo() && !confirm('O resumo mostra as quantidades esperadas. Exportar mesmo assim?')) return;
  baixarOuCompartilhar(csvResumo(), `${nomeBase()}_resumo_${carimbo()}.csv`, 'text/csv');
});
$('#btn-exportar-reg').addEventListener('click', () => {
  if (!estado.registros.length) return toast('Nenhum registro ainda', true);
  baixarOuCompartilhar(csvRegistros(), `${nomeBase()}_registros_${carimbo()}.csv`, 'text/csv');
});

// ---------- Equipe: enviar / juntar conferência (JSON) ----------
$('#btn-enviar-json').addEventListener('click', async () => {
  if (!estado.ordem.length) return toast('Nada para enviar', true);
  const fotosObj = {};
  for (const i of itensLista()) if (i.fotoId) fotosObj[i.fotoId] = await fotos.get(i.fotoId).catch(() => null);
  const { registros, removidos, ...conferencia } = estado;
  const pacote = { app: 'inventario-pwa', formato: 2, enviadoPor: opcoes.conferente, enviadoEm: Date.now(),
    conferencia, registros, removidos, fotos: fotosObj };
  const quem = semAcento(opcoes.conferente || 'aparelho').replace(/[^\w-]+/g, '_');
  baixarOuCompartilhar(JSON.stringify(pacote), `${nomeBase()}_${quem}_${carimbo()}.json`, 'application/json');
});

$('#input-json').addEventListener('change', async (e) => {
  const arq = e.target.files[0];
  e.target.value = '';
  if (!arq) return;
  try { await juntar(JSON.parse(await arq.text())); }
  catch (err) { toast(err.message || 'Arquivo inválido', true); }
});

async function juntar(p) {
  if (p?.app !== 'inventario-pwa' || !p.conferencia?.itens) throw new Error('Este arquivo não é uma conferência deste app');
  const c = p.conferencia;
  const salvarFotos = async () => {
    for (const [id, url] of Object.entries(p.fotos || {})) if (url) await fotos.put(id, url);
  };
  if (c.id !== estado.id) {
    if (estado.ordem.length && !confirm(`Este arquivo é de outra conferência ("${c.nome || 'sem nome'}"). Substituir a conferência atual por ela?`)) return;
    await fotos.limpar().catch(() => {});
    estado = { ...estadoVazio(), ...c, registros: p.registros || [], removidos: p.removidos || [] };
    await salvarFotos();
    ultimoCodigo = null;
    salvar(); render();
    toast(`Conferência "${c.nome || 'sem nome'}" carregada`);
    return irPara('contar');
  }
  // Mesma conferência: junta sem duplicar
  const removidos = new Set([...estado.removidos, ...(p.removidos || [])]);
  const ids = new Set(estado.registros.map((r) => r.id));
  let novosReg = 0, novosItens = 0;
  for (const cod of c.ordem) {
    const dele = c.itens[cod], meu = estado.itens[cod];
    if (!meu) { estado.itens[cod] = dele; estado.ordem.push(cod); novosItens++; }
    else if (meu.novo) {
      if (meu.descricao === DESC_PADRAO && dele.descricao !== DESC_PADRAO) meu.descricao = dele.descricao;
      if (!meu.fotoId && dele.fotoId) meu.fotoId = dele.fotoId;
    }
  }
  for (const r of p.registros || []) {
    if (!ids.has(r.id) && !removidos.has(r.id)) { estado.registros.push(r); novosReg++; }
  }
  estado.registros = estado.registros.filter((r) => !removidos.has(r.id)).sort((a, b) => a.ts - b.ts);
  estado.removidos = [...removidos];
  if (c.recontagem) {
    if (!estado.recontagem) estado.recontagem = c.recontagem;
    else {
      estado.recontagem.codigos = [...new Set([...estado.recontagem.codigos, ...c.recontagem.codigos])];
      if (c.recontagem.fim && !estado.recontagem.fim) estado.recontagem.fim = c.recontagem.fim;
    }
  }
  await salvarFotos();
  salvar(); render();
  toast(`Juntado: ${novosReg} leituras novas${novosItens ? ` e ${novosItens} itens fora da lista` : ''}${p.enviadoPor ? ` de ${p.enviadoPor}` : ''}`);
}

// ---------- Ajustes ----------
for (const k of ['som', 'vibrar', 'continuo', 'cega']) {
  const el = $(`#opt-${k}`);
  el.checked = opcoes[k];
  el.addEventListener('change', () => { opcoes[k] = el.checked; salvarOpcoes(); render(); });
}
$('#input-nome').value = estado.nome;
$('#input-nome').addEventListener('change', (e) => { estado.nome = e.target.value.trim(); salvar(); render(); });

$('#btn-zerar-contagem').addEventListener('click', async () => {
  if (!confirm('Zerar todas as contagens? A 2ª contagem e os itens fora da lista também serão removidos.')) return;
  for (const c of estado.ordem) if (estado.itens[c].novo) delete estado.itens[c];
  estado.ordem = estado.ordem.filter((c) => estado.itens[c]);
  estado.registros = []; estado.removidos = []; estado.recontagem = null;
  estado.id = uid(); // vira outra conferência: arquivos antigos não se misturam
  await fotos.limpar().catch(() => {});
  ultimoCodigo = null;
  salvar(); render(); toast('Contagens zeradas');
});
$('#btn-apagar').addEventListener('click', async () => {
  if (!confirm('Apagar lista, contagens e fotos deste aparelho?')) return;
  estado = estadoVazio(); ultimoCodigo = null; $('#input-nome').value = '';
  await fotos.limpar().catch(() => {});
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
navigator.storage?.persist?.();

render();
