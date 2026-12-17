'use strict';

/* ================= utilidades ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const moneda = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
const fm = n => moneda.format(n || 0);
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const redondeo = n => Math.round((n + Number.EPSILON) * 100) / 100;
const pad = n => String(n).padStart(2, '0');
const fechaCorta = iso => { const d = new Date(iso); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
const fechaHora = iso => { const d = new Date(iso); return `${fechaCorta(iso)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const cantidad = n => (Number.isInteger(n) ? String(n) : String(redondeo(n)));

const VERSION_APP = '29';
const LISTAS = [{ k: 'p', n: 'Minorista' }, { k: 'y', n: 'Mayorista' }, { k: 'k', n: 'PISTA' }];
const nombreLista = k => (LISTAS.find(l => l.k === k) || LISTAS[0]).n;

/* ================= almacenamiento local (IndexedDB) ================= */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('rk-ventas', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  get(k) {
    return new Promise((res, rej) => {
      const q = this.db.transaction('kv').objectStore('kv').get(k);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
  },
  set(k, v) {
    return new Promise((res, rej) => {
      const t = this.db.transaction('kv', 'readwrite');
      t.objectStore('kv').put(v, k);
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  },
  clear() {
    return new Promise((res, rej) => {
      const t = this.db.transaction('kv', 'readwrite');
      t.objectStore('kv').clear();
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    });
  }
};

/* ================= estado ================= */
const MEDIOS_PAGO = ['EFECTIVO', 'TRANSFERENCIA', 'DEBITO', 'CREDITO', 'OTRO'];
const S = {
  productos: [], porCodigo: new Map(), porBarras: new Map(), vendidos: new Map(),
  clientes: [], ventas: [], meta: null,
  cfg: {
    vendedores: ['EDUARDO', 'COLO', 'PABLO'], condiciones: ['Contado', '15 Dias F.F.', '30 Dias F.F.', 'Cta Cte'],
    mediosPago: [...MEDIOS_PAGO], vendedor: 'PABLO', condicion: 'Contado', medio: 'EFECTIVO',
    lista: 'p', autoAgregar: false, siguienteRemito: 1, prefijoRemito: 'FV000-', bloqueoMin: 5, vendedorCambiaLista: true
  },
  cart: [], current: null, qty: 1, vista: 'venta', instalar: null,
  ingresos: [], bajas: [], proveedores: [], imagenes: {}, ingresados: new Map(), ingCart: [], ingCurrent: null, ingQty: 1,
  cuentas: [], ctaSel: null, ctaCurrent: null, ctaQty: 1,
  gastos: [], gEdit: null, gPeriodo: 'mes',
  faltantes: [], pedidos: [], falSel: new Set(), falFiltro: 'pendiente', falProd: null,
  pin: null, pinV: null, huella: null, modo: 'admin', modoPendiente: 'admin',
  intentos: { fallos: 0, hasta: 0 }, bloqueado: false, ultimaActividad: Date.now()
};
const esVendedor = () => S.modo === 'vendedor';

const guardar = (...claves) => Promise.all(claves.map(k => DB.set(k, k === 'cfg' ? S.cfg : S[k])));

function indexar() {
  S.porCodigo.clear(); S.porBarras.clear();
  for (const p of S.productos) {
    p._q = norm(`${p.c} ${p.d} ${p.b || ''}`);
    S.porCodigo.set(p.c, p);
    if (p.b) S.porBarras.set(p.b, p);
  }
}
function calcularVendidos() {
  S.vendidos.clear();
  for (const v of S.ventas) {
    if (v.anulada) continue;
    for (const it of v.items) S.vendidos.set(it.c, (S.vendidos.get(it.c) || 0) + it.q);
  }
  // lo cargado en cuentas corrientes abiertas ya salio del stock
  for (const c of S.cuentas) for (const it of c.items) S.vendidos.set(it.c, (S.vendidos.get(it.c) || 0) + it.q);
  S.ingresados.clear();
  for (const g of S.ingresos) {
    if (g.anulado) continue;
    for (const it of g.items) S.ingresados.set(it.c, (S.ingresados.get(it.c) || 0) + it.q);
  }
}
const disponible = c => { const p = S.porCodigo.get(c); return p ? redondeo(p.s + (S.ingresados.get(c) || 0) - (S.vendidos.get(c) || 0)) : 0; };
const precioDe = (p, l) => (typeof p[l] === 'number' && p[l] > 0 ? p[l] : 0);
const estadoStock = p => { const d = disponible(p.c); return d <= 0 ? 'bad' : (p.m > 0 && d <= p.m ? 'warn' : 'ok'); };
const imgProd = (p, clase) => { const u = S.imagenes[p.c]; return u ? `<img class="${clase}" src="${u}" alt="" loading="lazy">` : ''; };
const ubicacion = p =>(p && p.u ? `<div class="ubic">Ubicación: <b>${esc(p.u)}</b></div>` : '');
const chipStock = p =>`<span class="chip ${estadoStock(p)}">Stock ${cantidad(disponible(p.c))}</span>`;
const totalCarrito = () => redondeo(S.cart.reduce((a, x) => a + x.q * x.pu, 0));
/* ================= avisos, sonido, dialogos ================= */
let toastT;
function toast(msg, tipo = '') {
  const t = $('#toast');
  t.textContent = msg; t.className = 'show ' + tipo;
  clearTimeout(toastT); toastT = setTimeout(() => { t.className = ''; }, 2800);
}
let audio;
function beep(ok = true) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 880 : 220; g.gain.value = 0.08;
    o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + (ok ? 0.08 : 0.25));
  } catch { /* sin audio */ }
  if (navigator.vibrate) navigator.vibrate(ok ? 30 : [80, 40, 80]);
}
function modal({ titulo, html = '', botones }) {
  return new Promise(res => {
    const m = $('#modal');
    m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><h3>${esc(titulo)}</h3><div>${html}</div>
      <div class="sheet-f">${botones.map((b, i) => `<button type="button" class="btn ${b.cls || ''}" data-m="${i}">${esc(b.t)}</button>`).join('')}</div></div>`;
    m.hidden = false;
    const cerrar = v => { m.hidden = true; m.innerHTML = ''; m.onclick = null; document.removeEventListener('keydown', esc27); res(v); };
    const esc27 = e => { if (e.key === 'Escape') cerrar(undefined); };
    document.addEventListener('keydown', esc27);
    m.onclick = e => {
      const b = e.target.closest('[data-m]');
      if (b) cerrar(botones[+b.dataset.m].v); else if (e.target === m) cerrar(undefined);
    };
  });
}
const confirmar = (titulo, html, ok = 'Aceptar', cls = 'primary') =>
  modal({ titulo, html, botones: [{ t: 'Cancelar', v: false }, { t: ok, v: true, cls }] });

/* ================= navegacion ================= */
function mostrar(v) {
  ocultarSug();
  if (esVendedor() && (v === 'datos' || v === 'ingreso' || v === 'gastos')) v = 'venta';
  S.vista = v;
  if (v === 'cuentas') S.ctaCurrent = null;
  $$('.vista').forEach(s => { s.hidden = s.id !== 'v-' + v; });
  $$('.tabs button').forEach(b => { if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  if (v === 'productos') renderProductos();
  if (v === 'ventas') renderVentas();
  if (v === 'datos') renderDatos();
  if (v === 'ingreso') renderIngreso();
  if (v === 'cuentas') renderCuentas();
  if (v === 'gastos') renderGastos();
  if (v === 'faltantes') renderFaltantes();
  window.scrollTo(0, 0);
  if (v === 'venta' && matchMedia('(pointer:fine)').matches) $('#scan').focus();
  if (v === 'ingreso' && matchMedia('(pointer:fine)').matches) $('#scanIng').focus();
}

/* ================= venta: busqueda y tarjeta ================= */
/* ================= busqueda por nombre (sugerencias) ================= */
const codigoExacto = texto => {
  const t = String(texto || '').trim().replace(/^\*+|\*+$/g, '').toUpperCase();
  return !!(t && (S.porBarras.has(t) || S.porCodigo.has(t)));
};
// Productos cuyo codigo o nombre contiene lo escrito (todas las palabras, sin importar mayusculas ni acentos).
// Si no hay ninguno con todas las palabras, se ofrecen los que tienen alguna.
function sugerir(texto) {
  const t = norm(texto).trim();
  if (t.length < 2) return { lista: [], total: 0, parcial: false };
  const toks = t.split(/\s+/).filter(Boolean);
  const todos = [], algunos = [];
  for (const p of S.productos) {
    let n = 0;
    for (const k of toks) if (p._q.includes(k)) n++;
    if (n === toks.length) {
      const c = norm(p.c), d = norm(p.d);
      todos.push({ p, r: c === t ? 0 : c.startsWith(t) ? 1 : d.startsWith(t) ? 2 : c.includes(t) ? 3 : 4 });
    } else if (n > 0 && toks.length > 1) algunos.push({ p, n });
  }
  if (todos.length) {
    todos.sort((a, b) => a.r - b.r || a.p.d.localeCompare(b.p.d));
    return { lista: todos.slice(0, 50).map(x => x.p), total: todos.length, parcial: false };
  }
  algunos.sort((a, b) => b.n - a.n || a.p.d.localeCompare(b.p.d));
  return { lista: algunos.slice(0, 30).map(x => x.p), total: algunos.length, parcial: true };
}
const ocultarSug = () => { for (const id of ['#sug', '#sugIng', '#sugCta', '#sugFal']) { const b = $(id); b.hidden = true; b.innerHTML = ''; } };
const campoDe = donde => $(donde === 'ingreso' ? '#scanIng' : donde === 'cuenta' ? '#scanCta' : donde === 'faltante' ? '#scanFal' : '#scan');
function mostrarSug(donde) {
  const input = campoDe(donde);
  const box = $(donde === 'ingreso' ? '#sugIng' : donde === 'cuenta' ? '#sugCta' : donde === 'faltante' ? '#sugFal' : '#sug');
  const txt = input.value;
  if (txt.trim().length < 2 || codigoExacto(txt)) { box.hidden = true; box.innerHTML = ''; return; }
  const r = sugerir(txt);
  if (!r.lista.length) { box.innerHTML = '<p class="nota" style="padding:8px 4px">Sin coincidencias. Probá con otra palabra.</p>'; box.hidden = false; return; }
  box.innerHTML = (r.parcial ? '<p class="nota" style="padding:4px">No hay productos con todas las palabras; estos coinciden con alguna.</p>' : '')
    + r.lista.map(p => {
      const v = precioDe(p, S.cfg.lista);
      const der = donde === 'ingreso' || donde === 'faltante' ? chipStock(p) : `${chipStock(p)}<small>${v ? fm(v) : 'Sin precio'}</small>`;
      return `<div class="item" data-act="sug" data-d="${donde}" data-c="${esc(p.c)}">${imgProd(p, 'thumb')}<div class="t"><b>${esc(p.d)}</b><small>${esc(p.c)}${p.u ? ' · Ubic. ' + esc(p.u) : ''}</small></div><div class="r">${der}</div></div>`;
    }).join('')
    + (r.total > r.lista.length ? `<p class="nota" style="padding:4px">Mostrando ${r.lista.length} de ${r.total}. Seguí escribiendo para afinar.</p>` : '');
  box.hidden = false;
}
let tSug;
const programarSug = donde => { clearTimeout(tSug); tSug = setTimeout(() => mostrarSug(donde), 150); };
function elegirSugerido(donde, codigo) {
  clearTimeout(tSug); ocultarSug();
  campoDe(donde).value = '';
  if (donde === 'ingreso') buscarIngreso(codigo);
  else if (donde === 'cuenta') buscarCuenta(codigo);
  else if (donde === 'faltante') elegirFaltante(codigo);
  else buscar(codigo);
}
// Enter: si es un codigo exacto lo busca; si no, elige el unico resultado o pide que elijas de la lista.
function enviarBusqueda(donde) {
  const input = campoDe(donde);
  const v = input.value;
  clearTimeout(tSug);
  if (!codigoExacto(v) && v.trim().length >= 2) {
    const r = sugerir(v);
    if (r.lista.length === 1) { elegirSugerido(donde, r.lista[0].c); return; }
    if (r.lista.length > 1) { mostrarSug(donde); toast('Elegí un producto de la lista'); return; }
  }
  if (donde === 'faltante') { ocultarSug(); elegirFaltante(v); return; }   // si no esta en la lista, el texto queda en el campo para anotarlo igual
  input.value = ''; ocultarSug();
  if (donde === 'ingreso') buscarIngreso(v); else if (donde === 'cuenta') buscarCuenta(v); else buscar(v);
}

function buscar(texto) {
  const t = String(texto || '').trim().replace(/^\*+|\*+$/g, '').toUpperCase();
  if (!t) return;
  const p = S.porBarras.get(t) || S.porCodigo.get(t);
  if (!p) {
    S.current = null; renderCard(); beep(false);
    toast(`No se encontró "${t}"`, 'bad');
    return;
  }
  beep(true);
  S.current = p; S.qty = 1;
  if (S.cfg.autoAgregar) { agregar(p, 1); } else { renderCard(); }
}
function procesarEscaneo(valor) {
  if (S.vista === 'ingreso') { $('#scanIng').value = ''; buscarIngreso(valor); return; }
  if (S.vista === 'cuentas') { $('#scanCta').value = ''; buscarCuenta(valor); return; }
  if (S.vista === 'faltantes') { $('#scanFal').value = ''; elegirFaltante(valor); return; }
  $('#scan').value = '';
  buscar(valor);
}

function renderCard() {
  const el = $('#card'), p = S.current;
  if (!p) { el.innerHTML = '<div class="card nada">Escaneá un código para ver precios y stock</div>'; return; }
  const vend = esVendedor();
  let precios;
  if (vend) {
    const v = precioDe(p, S.cfg.lista);
    precios = `<div class="precio-unico ${v ? '' : 'sin'}"><small>${nombreLista(S.cfg.lista)}</small><b>${v ? fm(v) : 'Sin precio'}</b></div>`;
  } else {
    precios = LISTAS.map(l => {
      const v = precioDe(p, l.k);
      return `<button type="button" class="precio ${l.k === S.cfg.lista ? 'sel' : ''} ${v ? '' : 'sin'}" data-act="lista" data-l="${l.k}">
        <small>${l.n}</small><b>${v ? fm(v) : 'Sin precio'}</b></button>`;
    }).join('');
  }
  el.innerHTML = `<div class="card">
    <div class="card-h">${imgProd(p, 'thumb-lg')}<div class="card-t"><div class="code">${esc(p.c)}</div><div class="desc">${esc(p.d)}</div>${ubicacion(p)}</div>${chipStock(p)}</div>
    <div class="precios ${vend ? 'uno' : ''}">${precios}</div>
    <div class="row">
      <div class="stepper"><button type="button" data-act="card-q" data-d="-1" aria-label="Menos">&minus;</button>
        <input type="number" id="cardQty" min="1" step="any" value="${S.qty}" aria-label="Cantidad">
        <button type="button" data-act="card-q" data-d="1" aria-label="Más">+</button></div>
      <button type="button" class="btn primary big" data-act="agregar">Agregar a la venta</button>
    </div></div>`;
}

const listaFija = () => esVendedor() && !S.cfg.vendedorCambiaLista;
function renderListaSel() {
  $('#listaSel').innerHTML = listaFija()
    ? `<div class="lista-fija">Lista de precios: <b>${nombreLista(S.cfg.lista)}</b></div>`
    : LISTAS.map(l =>
      `<button type="button" class="${l.k === S.cfg.lista ? 'sel' : ''}" data-act="lista" data-l="${l.k}">${l.n}</button>`).join('');
}
function setLista(l) {
  if (listaFija()) return;
  S.cfg.lista = l;
  for (const x of S.cart) {
    if (x.manual) continue;
    const p = S.porCodigo.get(x.c);
    x.lista = l; x.pu = p ? precioDe(p, l) : 0;
  }
  guardar('cfg');
  renderListaSel(); renderCard(); renderCart(); renderCardCta();
}

/* ================= venta: carrito ================= */
function agregar(p, q) {
  q = Number(q) > 0 ? Number(q) : 1;
  const l = S.cfg.lista, pu = precioDe(p, l);
  const ex = S.cart.find(x => x.c === p.c && !x.manual && x.lista === l);
  if (ex) { ex.q = redondeo(ex.q + q); S.cart.splice(S.cart.indexOf(ex), 1); S.cart.unshift(ex); }   // el ultimo agregado queda arriba
  else S.cart.unshift({ c: p.c, d: p.d, q, lista: l, pu, manual: false });
  const enCarro = S.cart.filter(x => x.c === p.c).reduce((a, x) => a + x.q, 0);
  if (enCarro > disponible(p.c)) toast(`Stock insuficiente de ${p.c} (disponible ${cantidad(disponible(p.c))})`, 'bad');
  else if (!pu) toast(`${p.c} no tiene precio en ${nombreLista(l)}: ingresalo en la venta`, 'bad');
  else toast(`Agregado: ${p.c}`, 'ok');
  S.current = null; S.qty = 1;
  renderCard(); renderCart();
  if (matchMedia('(pointer:fine)').matches) $('#scan').focus();
}

function renderCart() {
  const el = $('#cart');
  $('#cartCount').textContent = S.cart.length ? `(${S.cart.length})` : '';
  if (!S.cart.length) { el.innerHTML = '<p class="vacio">Todavía no agregaste productos.</p>'; actualizarTotal(); return; }
  el.innerHTML = S.cart.map((x, i) => `
    <div class="line">
      <div class="l-info"><b>${esc(x.d)}</b><small>${esc(x.c)} · ${x.manual ? 'Precio manual' : esc(nombreLista(x.lista))}</small></div>
      <div class="l-ctl">
        <div class="stepper sm"><button type="button" data-act="cart-q" data-i="${i}" data-d="-1" aria-label="Menos">&minus;</button>
          <input type="number" inputmode="decimal" min="0" step="any" value="${x.q}" data-f="q" data-i="${i}" aria-label="Cantidad">
          <button type="button" data-act="cart-q" data-i="${i}" data-d="1" aria-label="Más">+</button></div>
        <label class="pu-wrap">$<input type="number" inputmode="decimal" min="0" step="any" value="${x.pu || ''}" placeholder="Precio"
          data-f="pu" data-i="${i}" class="${x.pu > 0 ? '' : 'falta'}" aria-label="Precio unitario"></label>
      </div>
      <div class="l-sub" id="sub-${i}">${fm(x.q * x.pu)}</div>
      <button type="button" class="x" data-act="cart-del" data-i="${i}" aria-label="Quitar">&times;</button>
    </div>`).join('');
  actualizarTotal();
}
const actualizarTotal = () => { $('#total').textContent = fm(totalCarrito()); };

function limpiarVenta() {
  S.cart = []; S.current = null; S.qty = 1;
  $('#cliente').value = '';
  renderCard(); renderCart();
}

async function confirmarVenta() {
  if (!S.cart.length) return toast('Agregá productos a la venta', 'bad');
  if (S.cart.some(x => !(x.q > 0))) return toast('Hay productos con cantidad 0', 'bad');
  if (S.cart.some(x => !(x.pu > 0))) return toast('Hay productos sin precio: ingresalo antes de confirmar', 'bad');

  const porCodigo = new Map();
  for (const x of S.cart) porCodigo.set(x.c, (porCodigo.get(x.c) || 0) + x.q);
  const faltan = [...porCodigo].filter(([c, q]) => q > disponible(c));
  if (faltan.length) {
    const html = '<ul>' + faltan.map(([c, q]) => `<li>${esc(c)}: pedís ${cantidad(q)}, hay ${cantidad(disponible(c))}</li>`).join('') + '</ul>';
    if (!await confirmar('Stock insuficiente', html + '<p>¿Confirmar la venta igual?</p>', 'Confirmar igual')) return;
  }

  const cliente = $('#cliente').value.trim() || 'Consumidor Final';
  const circuito = $('#circuito').value.trim();
  if (circuito && !(S.cfg.circuitos || []).some(x => claveCta(x) === claveCta(circuito))) S.cfg.circuitos = [...(S.cfg.circuitos || []), circuito];
  S.cfg.circuitoActual = circuito;   // queda cargado para las proximas ventas del mismo lugar
  const remito = S.cfg.siguienteRemito;
  const venta = {
    id: uid(), remito, nro: S.cfg.prefijoRemito + remito, fecha: new Date().toISOString(),
    cliente, circuito, vendedor: S.cfg.vendedor, condicion: S.cfg.condicion, medio: S.cfg.medio,
    items: S.cart.map(x => ({ c: x.c, d: x.d, q: x.q, pu: x.pu, lista: x.manual ? 'manual' : x.lista })),
    total: totalCarrito(), anulada: false, exportada: false
  };
  S.ventas.push(venta);
  S.cfg.siguienteRemito = remito + 1;
  calcularVendidos();
  await guardar('ventas', 'cfg');
  limpiarVenta();
  beep(true);
  toast(`Venta ${venta.nro} confirmada · ${fm(venta.total)}`, 'ok');
  renderEstado(); renderBadge();
  if (S.cfg.ticketAuto !== false) verTicket(venta);
}

/* ================= ticket / comprobante de la venta ================= */
const NEGOCIO = { nombre: 'REP KART', sub: 'Repuestos y accesorios para karting' };

// Pagos parciales de un remito/cuenta: null si no tiene.
function resumenPagos(v) {
  const ps = v.pagos || []; if (!ps.length) return null;
  const pagado = redondeo(ps.reduce((a, p) => a + p.monto, 0));
  return { pagos: ps, pagado, saldo: redondeo(v.total - pagado) };
}

function ticketHTML(v) {
  const rp = resumenPagos(v);
  const lineas = v.items.map(i => `<div class="t-it"><div>${esc(i.d)}</div>
      <div class="t-f"><span>${cantidad(i.q)} x ${fm(i.pu)}</span><b>${fm(i.q * i.pu)}</b></div><small>${esc(i.c)}${i.f ? ' · ' + fechaCorta(i.f) : ''}</small></div>`).join('');
  const unid = v.items.reduce((a, i) => a + i.q, 0);
  return `<div class="ticket" id="ticket">
    <img class="t-logo" src="logo.jpg" alt="Rep Kart">
    <div class="t-c"><b>${NEGOCIO.nombre}</b><br>${NEGOCIO.sub}</div>
    <div class="t-sep"></div>
    <div class="t-c"><b>${esc(tituloTicket(v))}</b></div>
    <div class="t-kv"><span>Fecha</span><span>${fechaHora(v.fecha)}</span></div>
    <div class="t-kv"><span>Cliente</span><span>${esc(v.cliente)}</span></div>
    ${v.circuito ? `<div class="t-kv"><span>Circuito</span><span>${esc(v.circuito)}</span></div>` : ''}
    <div class="t-kv"><span>Vendedor</span><span>${esc(v.vendedor)}</span></div>
    ${v.estadoCuenta ? '' : `<div class="t-kv"><span>Condición</span><span>${esc(v.condicion)}</span></div>
    ${rp ? '' : `<div class="t-kv"><span>Pago</span><span>${esc(v.medio)}</span></div>`}`}
    <div class="t-sep"></div>
    ${lineas}
    <div class="t-sep"></div>
    ${rp ? `<div class="t-kv"><span>Total</span><span>${fm(v.total)}</span></div>${rp.pagos.map(p => `<div class="t-kv"><span>${diaMesISO(p.fecha)} ${esc(p.medio)}</span><span>- ${fm(p.monto)}</span></div>`).join('')}` : ''}
    <div class="t-kv t-tot"><span>${v.estadoCuenta || rp ? 'SALDO' : 'TOTAL'}</span><span>${fm(rp ? rp.saldo : v.total)}</span></div>
    <div class="t-c t-s">${cantidad(redondeo(unid))} unidad${unid === 1 ? '' : 'es'}</div>
    <div class="t-sep"></div>
    <div class="t-c t-s">${v.estadoCuenta ? 'Cuenta corriente abierta: queda pendiente de pago' : '¡Gracias por su compra!'}<br>Comprobante no válido como factura</div>
  </div>`;
}
const tituloTicket = v => v.titulo || 'REMITO ' + v.nro;

function ticketTexto(v) {
  const rp = resumenPagos(v);
  const L = [`*${NEGOCIO.nombre}*`, NEGOCIO.sub, '', `*${tituloTicket(v)}*`, `Fecha: ${fechaHora(v.fecha)}`, `Cliente: ${v.cliente}`];
  if (v.circuito) L.push(`Circuito: ${v.circuito}`);
  L.push(`Vendedor: ${v.vendedor}`);
  if (!v.estadoCuenta) L.push(rp ? `Condición: ${v.condicion}` : `Pago: ${v.medio} (${v.condicion})`);
  L.push('');
  for (const i of v.items) L.push(`${cantidad(i.q)} x ${i.d} (${i.c})${i.f ? ' - ' + fechaCorta(i.f) : ''}`, `    ${fm(i.pu)} c/u = ${fm(i.q * i.pu)}`);
  L.push('');
  if (rp) { L.push(`Total: ${fm(v.total)}`); for (const p of rp.pagos) L.push(`Pago ${diaMesISO(p.fecha)} ${p.medio}: - ${fm(p.monto)}`); }
  L.push(`*${v.estadoCuenta || rp ? 'SALDO' : 'TOTAL'}: ${fm(rp ? rp.saldo : v.total)}*`, '', v.estadoCuenta ? 'Cuenta corriente abierta' : '¡Gracias por su compra!');
  return L.join('\n');
}

// Dibuja el ticket en un canvas (para compartirlo como imagen).
async function ticketCanvas(v) {
  const rp = resumenPagos(v);
  const W = 520, M = 28, F = 24, LH = 32;
  const cv = document.createElement('canvas'), cx = cv.getContext('2d');
  const fuente = (neg, px) => `${neg ? 'bold ' : ''}${px || F}px "Courier New", monospace`;
  const logo = await new Promise(r => { const im = new Image(); im.onload = () => r(im); im.onerror = () => r(null); im.src = 'logo.jpg'; });
  const envolver = (txt, f, ancho) => {
    cx.font = f; const out = []; let l = '';
    for (const p of String(txt).split(' ')) {
      const t = l ? l + ' ' + p : p;
      if (cx.measureText(t).width > ancho && l) { out.push(l); l = p; } else l = t;
    }
    if (l) out.push(l); return out;
  };
  const ops = [];
  const centro = (txt, neg, px) => envolver(txt, fuente(neg, px), W - 2 * M).forEach(s => ops.push({ k: 't', s, f: fuente(neg, px), a: 'c', h: LH }));
  const par = (a, b, neg, px) => {
    const f = fuente(neg, px), ancho = W - 2 * M; cx.font = f;
    if (cx.measureText(a).width + cx.measureText(b).width + 16 <= ancho) { ops.push({ k: 'kv', s: a, r: b, f, h: LH }); return; }
    // no entra en una sola linea: el titulo arriba y el valor abajo, alineado a la derecha
    envolver(a, f, ancho).forEach(s => ops.push({ k: 'kv', s, r: '', f, h: LH }));
    envolver(b, f, ancho).forEach(s => ops.push({ k: 'kv', s: '', r: s, f, h: LH }));
  };
  const sep = () => ops.push({ k: 'sep', h: LH * 0.8 });
  let logoH = 0;
  if (logo) { logoH = Math.round(150 * logo.height / logo.width); ops.push({ k: 'img', h: logoH + 12 }); }
  centro(NEGOCIO.nombre, true, 28); centro(NEGOCIO.sub, false, 20);
  sep(); centro(tituloTicket(v), true, 26);
  par('Fecha', fechaHora(v.fecha)); par('Cliente', v.cliente);
  if (v.circuito) par('Circuito', v.circuito);
  par('Vendedor', v.vendedor);
  if (!v.estadoCuenta) { par('Condición', v.condicion); if (!rp) par('Pago', v.medio); }
  sep();
  for (const i of v.items) {
    envolver(i.d, fuente(false), W - 2 * M).forEach(s => ops.push({ k: 't', s, f: fuente(false), a: 'l', h: LH }));
    par(`${cantidad(i.q)} x ${fm(i.pu)}`, fm(i.q * i.pu), true);
    ops.push({ k: 't', s: i.c + (i.f ? ' · ' + fechaCorta(i.f) : ''), f: fuente(false, 18), a: 'l', h: LH - 4, gris: true });
  }
  sep();
  if (rp) { par('Total', fm(v.total), true); for (const p of rp.pagos) par(`${diaMesISO(p.fecha)} ${p.medio}`, '- ' + fm(p.monto)); }
  par(v.estadoCuenta || rp ? 'SALDO' : 'TOTAL', fm(rp ? rp.saldo : v.total), true, 30); sep();
  centro(v.estadoCuenta ? 'Cuenta corriente abierta: pendiente de pago' : '¡Gracias por su compra!', false, v.estadoCuenta ? 18 : 22);
  centro('Comprobante no válido como factura', false, 18);
  const alto = ops.reduce((a, o) => a + o.h, 0) + 2 * M;
  cv.width = W; cv.height = alto;
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, alto); cx.fillStyle = '#000'; cx.textBaseline = 'middle';
  let y = M;
  for (const o of ops) {
    const cy = y + o.h / 2;
    if (o.k === 'img') cx.drawImage(logo, (W - 150) / 2, y, 150, logoH);
    else if (o.k === 'sep') { cx.fillRect(M, cy - 1, W - 2 * M, 2); }
    else {
      cx.font = o.f; cx.fillStyle = o.gris ? '#555' : '#000';
      if (o.k === 't') { cx.textAlign = o.a === 'c' ? 'center' : 'left'; cx.fillText(o.s, o.a === 'c' ? W / 2 : M, cy); }
      else { cx.textAlign = 'left'; cx.fillText(o.s, M, cy); cx.textAlign = 'right'; cx.fillText(o.r, W - M, cy); }
      cx.fillStyle = '#000';
    }
    y += o.h;
  }
  return cv;
}

async function compartirTicket(v, modo) {
  try {
    if (modo === 'txt') {
      const t = ticketTexto(v);
      if (navigator.share) await navigator.share({ title: tituloTicket(v), text: t });
      else { await navigator.clipboard.writeText(t); toast('Texto copiado'); }
      return;
    }
    const cv = await ticketCanvas(v);
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    const nombre = v.archivo ? `${v.archivo}.png` : `remito_${v.nro}.png`;
    const file = new File([blob], nombre, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: tituloTicket(v) }); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Ticket guardado como imagen en Descargas', 'ok');
  } catch (err) {
    if (err && err.name === 'AbortError') return;   // el usuario cerró el menú de compartir
    toast('No se pudo compartir el ticket', 'bad');
  }
}

function verTicket(v) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="ticket-wrap">${ticketHTML(v)}</div>
    <div class="sheet-f">
      <button type="button" class="btn primary" data-t="img">Compartir imagen</button>
      <button type="button" class="btn" data-t="print">Imprimir / PDF</button>
      <button type="button" class="btn" data-t="txt">Compartir texto</button>
      <button type="button" class="btn" data-t="x">Cerrar</button></div></div>`;
  m.hidden = false;
  const onKey = e => { if (e.key === 'Escape') cerrar(); };
  const cerrar = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; document.removeEventListener('keydown', onKey); };
  document.addEventListener('keydown', onKey);
  m.onclick = e => {
    const b = e.target.closest('[data-t]');
    if (!b) { if (e.target === m) cerrar(); return; }
    const t = b.dataset.t;
    if (t === 'x') cerrar(); else if (t === 'print') window.print(); else compartirTicket(v, t);
  };
}

/* ================= productos ================= */
function renderProductos() {
  const q = norm($('#busca').value).split(/\s+/).filter(Boolean);
  const bajo = $('#soloBajo').checked;
  const res = S.productos.filter(p => q.every(t => p._q.includes(t)) && (!bajo || estadoStock(p) !== 'ok'));
  const el = $('#listaProd');
  if (!S.productos.length) { el.innerHTML = '<p class="vacio">Sin datos. Importá datos.json en la pestaña Datos.</p>'; return; }
  const MAX = 80;
  el.innerHTML = res.slice(0, MAX).map(p => {
    const v = precioDe(p, esVendedor() ? S.cfg.lista : 'p');
    return `<div class="item" data-act="prod" data-c="${esc(p.c)}">${imgProd(p, 'thumb')}<div class="t"><b>${esc(p.d)}</b><small>${esc(p.c)}${p.u ? ' · Ubic. ' + esc(p.u) : ''}</small></div>
      <div class="r">${chipStock(p)}<small>${v ? fm(v) : 'Sin precio'}</small></div></div>`;
  }).join('') + (res.length > MAX ? `<p class="vacio">Mostrando ${MAX} de ${res.length}. Afiná la búsqueda.</p>` : '')
    + (!res.length ? '<p class="vacio">Sin resultados.</p>' : '');
}

async function detalleProducto(c) {
  const p = S.porCodigo.get(c); if (!p) return;
  const listas = esVendedor() ? LISTAS.filter(l => l.k === S.cfg.lista) : LISTAS;
  const filas = listas.map(l => `<div class="kv"><span>${l.n}</span><b>${precioDe(p, l.k) ? fm(precioDe(p, l.k)) : 'Sin precio'}</b></div>`).join('');
  const html = `${imgProd(p, 'thumb-xl')}<p class="muted">${esc(p.d)}</p>
    <div class="kv"><span>Código</span><b>${esc(p.c)}</b></div>
    <div class="kv"><span>Código de barras</span><b>${esc(p.b || '-')}</b></div>
    <div class="kv"><span>Ubicación</span><b>${esc(p.u || '-')}</b></div>
    <div class="kv"><span>Stock actual</span><b>${cantidad(disponible(p.c))}</b></div>
    <div class="kv"><span>Stock mínimo</span><b>${cantidad(p.m || 0)}</b></div>${filas}`;
  const r = await modal({ titulo: p.c, html, botones: [{ t: 'Cerrar', v: false }, { t: 'Agregar a la venta', v: true, cls: 'primary' }] });
  if (r) { S.current = p; S.qty = 1; mostrar('venta'); renderCard(); }
}

/* ================= ventas realizadas ================= */
function renderVentas() {
  const activas = S.ventas.filter(v => !v.anulada);
  const pend = activas.filter(v => !v.exportada);
  $('#resumenVentas').innerHTML = `
    <div class="kv"><span>Ventas guardadas en este dispositivo</span><b>${activas.length}</b></div>` + (esVendedor() ? '' : `
    <div class="kv"><span>Pendientes de exportar</span><b>${pend.length} · ${fm(pend.reduce((a, v) => a + v.total, 0))}</b></div>`
    + (S.bajas.length ? `
    <div class="kv"><span>Anulaciones para borrar del Excel</span><b>${S.bajas.filter(b => !b.exportada).length} pendientes</b></div>
    <div class="row" style="margin-top:8px"><button type="button" class="btn" data-act="exportar-bajas">Exportar anulaciones</button></div>` : ''));
  const el = $('#listaVentas');
  if (!S.ventas.length) { el.innerHTML = '<p class="vacio">Todavía no hay ventas.</p>'; return; }
  el.innerHTML = [...S.ventas].reverse().map(v => `
    <details class="venta ${v.anulada ? 'anulada' : ''}">
      <summary><div><b>${esc(v.nro)}</b> · ${esc(v.cliente)}${v.circuito ? ' · ' + esc(v.circuito) : ''}<br><small class="muted">${fechaHora(v.fecha)} · ${esc(v.vendedor)} · ${v.pagos && v.pagos.length ? `pagó ${fm(resumenPagos(v).pagado)} · saldo ${fm(resumenPagos(v).saldo)}` : esc(v.medio)}
        ${v.anulada ? ' · ANULADA' + (v.anuladaPost ? ' (ya estaba exportada: anularla también en el Excel)' : '') : (v.exportada ? ' · exportada' : '')}</small></div>
        <div class="s-der"><b>${fm(v.total)}</b>${v.anulada || esVendedor() ? '' : `<button type="button" class="btn-mini" data-act="anular" data-id="${esc(v.id)}">Anular</button>`}</div></summary>
      ${v.items.map(i => `<div class="lin"><span>${cantidad(i.q)} × ${esc(i.c)} <small class="muted">${esc(i.d)}</small></span><span>${fm(i.q * i.pu)}</span></div>`).join('')}
      <div class="acc"><button type="button" class="btn" data-act="ticket" data-id="${esc(v.id)}">Ver / compartir remito</button>
        ${v.anulada || esVendedor() ? '' : `<button type="button" class="btn danger" data-act="anular" data-id="${esc(v.id)}">Anular venta</button>`}</div>
    </details>`).join('');
}
function renderBadge() {
  const n = S.ventas.filter(v => !v.anulada && !v.exportada).length;
  const b = $('#badgeVentas'); b.hidden = !n; b.textContent = n;
  renderBadgeCuentas();
}
async function anularVenta(id) {
  const v = S.ventas.find(x => x.id === id); if (!v || v.anulada || esVendedor()) return;
  const aviso = v.exportada
    ? `<p>Esta venta ya se había exportado: después podés exportar las anulaciones y la macro la borra también del Excel.</p>` : '';
  if (!await confirmar('Anular venta', `<p>Se anula <b>${esc(v.nro)}</b> (${fm(v.total)}): la mercadería vuelve al stock y no queda ningún registro de la venta.</p>${aviso}`, 'Anular', 'danger')) return;
  quitarVenta(v);
  calcularVendidos(); await guardar('ventas', 'bajas');
  renderVentas(); renderBadge(); toast('Venta anulada');
}
// Saca la venta de la lista. Si ya se habia exportado, deja un aviso minimo para que la macro la borre del Excel.
function quitarVenta(v) {
  if (v.exportada) {
    S.bajas.push({ id: uid(), tipo: 'venta', remito: v.remito, nro: v.nro, fecha: v.fecha, total: v.total, exportada: false,
      items: v.items.map(i => ({ c: i.c, q: i.q })) });
  }
  S.ventas = S.ventas.filter(x => x !== v);
}

/* ================= cuentas corrientes ================= */
// Una cuenta = cliente + circuito. Los productos se van cargando en distintos dias (descuentan stock al cargarse).
// "Finalizar" muestra un ticket del estado de la cuenta; "Cerrar" la convierte en una venta (remito, condicion Cta Cte)
// que sale en el mismo circuito de exportacion que las demas ventas.
const cuentaSel = () => S.cuentas.find(c => c.id === S.ctaSel) || null;
const totalCuenta = c => redondeo(c.items.reduce((a, x) => a + x.q * x.pu, 0));
const claveCta = s => norm(s).trim().replace(/\s+/g, ' ');
// pagos parciales (entregas a cuenta): cada pago = {id, fecha 'YYYY-MM-DD', monto, medio}
const pagadoCta = c => redondeo((c.pagos || []).reduce((a, p) => a + p.monto, 0));
const saldoCta = c => redondeo(totalCuenta(c) - pagadoCta(c));
const diaMesISO = s => fechaDeISO(s).slice(0, 5);
const porFecha =items => [...items].sort((a, b) => String(a.f).localeCompare(String(b.f)));

function renderBadgeCuentas() {
  const b = $('#badgeCuentas'); if (!b) return;
  b.hidden = !S.cuentas.length; b.textContent = S.cuentas.length;
}

function renderCuentas() {
  let c = cuentaSel();
  if (S.ctaSel && !c) S.ctaSel = null;
  $('#ctaLista').hidden = !!c; $('#ctaDetalle').hidden = !c;
  $('#dlCircuitos').innerHTML = (S.cfg.circuitos || []).map(x => `<option value="${esc(x)}">`).join('');
  if (!c) renderListaCuentas();
  else {
    $('#ctaTitulo').textContent = c.cliente;
    $('#ctaSub').textContent = (c.circuito ? c.circuito + ' · ' : '') + 'abierta desde el ' + fechaCorta(c.creada);
    renderCardCta(); renderLineasCta();
  }
  renderBadgeCuentas();
}

function renderListaCuentas() {
  $('#ctaCount').textContent = S.cuentas.length ? `(${S.cuentas.length})` : '';
  const el = $('#ctaItems');
  if (!S.cuentas.length) { el.innerHTML = '<p class="vacio">No hay cuentas abiertas.</p>'; return; }
  const orden = [...S.cuentas].sort((a, b) => String(b.actualizada || b.creada).localeCompare(String(a.actualizada || a.creada)));
  el.innerHTML = orden.map(c => {
    const pag = pagadoCta(c);
    return `<div class="item" data-act="cta-abrir" data-id="${esc(c.id)}">
    <div class="t"><b>${esc(c.cliente)}</b><small class="sub">${c.circuito ? esc(c.circuito) + ' · ' : ''}${c.items.length} producto${c.items.length === 1 ? '' : 's'} · último movimiento ${fechaCorta(c.actualizada || c.creada)}${pag ? ` · entregó ${fm(pag)}` : ''}</small></div>
    <div class="r"><b>${fm(saldoCta(c))}</b>${pag ? '<small class="sub">saldo</small>' : ''}</div></div>`;
  }).join('');
}

async function crearCuenta() {
  let cliente = $('#ctaCliente').value.trim();
  const circuito = $('#ctaCircuito').value.trim();
  if (!cliente) return toast('Escribí el nombre del cliente', 'bad');
  const conocido = S.clientes.find(x => claveCta(x) === claveCta(cliente));
  if (conocido) cliente = conocido;
  let c = S.cuentas.find(x => claveCta(x.cliente) === claveCta(cliente) && claveCta(x.circuito) === claveCta(circuito));
  if (c) toast('Esa cuenta ya estaba abierta: seguí cargando', 'ok');
  else {
    const ahora = new Date().toISOString();
    c = { id: uid(), cliente, circuito, creada: ahora, actualizada: ahora, items: [] };
    S.cuentas.push(c);
    if (circuito && !(S.cfg.circuitos || []).some(x => claveCta(x) === claveCta(circuito))) S.cfg.circuitos = [...(S.cfg.circuitos || []), circuito];
    await guardar('cuentas', 'cfg');
  }
  $('#ctaCliente').value = ''; $('#ctaCircuito').value = '';
  S.ctaSel = c.id; S.ctaCurrent = null; S.ctaQty = 1;
  renderCuentas(); window.scrollTo(0, 0);
  if (matchMedia('(pointer:fine)').matches) $('#scanCta').focus();
}

function buscarCuenta(texto) {
  const c = cuentaSel(); if (!c) return;
  const t = String(texto || '').trim().replace(/^\*+|\*+$/g, '').toUpperCase();
  if (!t) return;
  const p = S.porBarras.get(t) || S.porCodigo.get(t);
  if (!p) { S.ctaCurrent = null; renderCardCta(); beep(false); toast(`No se encontró "${t}"`, 'bad'); return; }
  beep(true);
  S.ctaCurrent = p; S.ctaQty = 1;
  if (S.cfg.autoAgregar) agregarCuenta(p, 1); else renderCardCta();
}

function renderCardCta() {
  const el = $('#cardCta'), p = S.ctaCurrent;
  if (!p) { el.innerHTML = '<div class="card nada">Escaneá o buscá el producto que se lleva</div>'; return; }
  const vend = esVendedor();
  let precios;
  if (vend) {
    const v = precioDe(p, S.cfg.lista);
    precios = `<div class="precio-unico ${v ? '' : 'sin'}"><small>${nombreLista(S.cfg.lista)}</small><b>${v ? fm(v) : 'Sin precio'}</b></div>`;
  } else {
    precios = LISTAS.map(l => {
      const v = precioDe(p, l.k);
      return `<button type="button" class="precio ${l.k === S.cfg.lista ? 'sel' : ''} ${v ? '' : 'sin'}" data-act="lista" data-l="${l.k}">
        <small>${l.n}</small><b>${v ? fm(v) : 'Sin precio'}</b></button>`;
    }).join('');
  }
  el.innerHTML = `<div class="card">
    <div class="card-h">${imgProd(p, 'thumb-lg')}<div class="card-t"><div class="code">${esc(p.c)}</div><div class="desc">${esc(p.d)}</div>${ubicacion(p)}</div>${chipStock(p)}</div>
    <div class="precios ${vend ? 'uno' : ''}">${precios}</div>
    <div class="row">
      <div class="stepper"><button type="button" data-act="cta-card-q" data-d="-1" aria-label="Menos">&minus;</button>
        <input type="number" id="ctaCardQty" min="1" step="any" value="${S.ctaQty}" aria-label="Cantidad">
        <button type="button" data-act="cta-card-q" data-d="1" aria-label="Más">+</button></div>
      <button type="button" class="btn primary big" data-act="cta-agregar">Agregar a la cuenta</button>
    </div></div>`;
}

function agregarCuenta(p, q) {
  const c = cuentaSel(); if (!c) return;
  q = Number(q) > 0 ? Number(q) : 1;
  const l = S.cfg.lista, pu = precioDe(p, l), ahora = new Date().toISOString(), dia = fechaCorta(ahora);
  const ex = c.items.find(x => x.c === p.c && !x.manual && x.lista === l && x.pu === pu && fechaCorta(x.f) === dia);
  if (ex) ex.q = redondeo(ex.q + q);
  else c.items.push({ id: uid(), c: p.c, d: p.d, q, lista: l, pu, manual: false, f: ahora });
  c.actualizada = ahora;
  calcularVendidos(); guardar('cuentas');
  if (disponible(p.c) < 0) toast(`Stock insuficiente de ${p.c} (disponible ${cantidad(disponible(p.c))})`, 'bad');
  else if (!pu) toast(`${p.c} no tiene precio en ${nombreLista(l)}: ingresalo en la cuenta`, 'bad');
  else toast(`Agregado a la cuenta: ${p.c}`, 'ok');
  S.ctaCurrent = null; S.ctaQty = 1;
  renderCardCta(); renderLineasCta(); renderBadgeCuentas();
  if (matchMedia('(pointer:fine)').matches) $('#scanCta').focus();
}

function renderLineasCta() {
  const c = cuentaSel(); if (!c) return;
  $('#ctaLinCount').textContent = c.items.length ? `(${c.items.length})` : '';
  $('#ctaTotal').textContent = fm(totalCuenta(c));
  renderPagosCta(c);
  const el = $('#ctaLineas');
  if (!c.items.length) { el.innerHTML = '<p class="vacio">Todavía no cargaste productos en esta cuenta.</p>'; return; }
  let dia = '', html = '';
  for (const { x, i } of c.items.map((x, i) => ({ x, i })).sort((a, b) => String(b.x.f).localeCompare(String(a.x.f)))) {
    const d = fechaCorta(x.f);
    if (d !== dia) { dia = d; html += `<div class="cta-dia">${d}</div>`; }
    html += `<div class="line">
      <div class="l-info"><b>${esc(x.d)}</b><small>${esc(x.c)} · ${x.manual ? 'Precio manual' : esc(nombreLista(x.lista))}</small></div>
      <div class="l-ctl">
        <div class="stepper sm"><button type="button" data-act="cta-q" data-i="${i}" data-d="-1" aria-label="Menos">&minus;</button>
          <input type="number" inputmode="decimal" min="0" step="any" value="${x.q}" data-f="cq" data-i="${i}" aria-label="Cantidad">
          <button type="button" data-act="cta-q" data-i="${i}" data-d="1" aria-label="Más">+</button></div>
        <label class="pu-wrap">$<input type="number" inputmode="decimal" min="0" step="any" value="${x.pu || ''}" placeholder="Precio"
          data-f="cpu" data-i="${i}" class="${x.pu > 0 ? '' : 'falta'}" aria-label="Precio unitario"></label>
      </div>
      <div class="l-sub" id="csub-${i}">${fm(x.q * x.pu)}</div>
      <button type="button" class="x" data-act="cta-del" data-i="${i}" aria-label="Quitar">&times;</button>
    </div>`;
  }
  el.innerHTML = html;
}

let tGuardarCta;
function cambioCuenta() {
  const c = cuentaSel(); if (c) c.actualizada = new Date().toISOString();
  calcularVendidos();
  clearTimeout(tGuardarCta); tGuardarCta = setTimeout(() => guardar('cuentas'), 400);
}

// Panel de pagos parciales de la cuenta abierta: lista de entregas, total pagado y saldo.
function renderPagosCta(c) {
  const el = $('#ctaPagos'); if (!el) return;
  const pagos = c.pagos || [], admin = !esVendedor();
  const lin = pagos.map(p => `<div class="lin"><span>${diaMesISO(p.fecha)} · ${esc(p.medio)}</span><span class="cp-der">${fm(p.monto)}${admin ? ` <button type="button" class="btn-mini" data-act="cta-pago-quitar" data-p="${esc(p.id)}">Quitar</button>` : ''}</span></div>`).join('');
  el.innerHTML = `${pagos.length ? `<h3 class="sub-t">Pagos a cuenta</h3>${lin}
    <div class="kv"><span>Pagado</span><b id="ctaPagado">${fm(pagadoCta(c))}</b></div>` : ''}
    <div class="total saldo ${saldoCta(c) > 0.005 ? 'debe' : 'ok'}"><span>${pagos.length ? 'Saldo a pagar' : 'Saldo'}</span><b id="ctaSaldo">${fm(saldoCta(c))}</b></div>
    <div class="row" style="margin-top:10px"><button type="button" class="btn" data-act="cta-pagar">Registrar pago a cuenta</button></div>`;
}
// al tipear cantidades/precios solo se actualizan los importes (sin redibujar, para no perder el foco)
function actualizarSaldoCta(c) {
  const s = $('#ctaSaldo'); if (!s) return;
  s.textContent = fm(saldoCta(c));
  s.closest('.saldo').classList.toggle('debe', saldoCta(c) > 0.005); s.closest('.saldo').classList.toggle('ok', saldoCta(c) <= 0.005);
}

async function registrarPagoCta() {
  const c = cuentaSel(); if (!c) return;
  const saldo = saldoCta(c);
  if (!c.items.length) return toast('Primero cargá productos en la cuenta', 'bad');
  if (saldo <= 0.005) return toast('La cuenta no tiene saldo pendiente');
  let fecha = hoyISO(), monto = String(saldo).replace('.', ','), medio = S.cfg.medio;
  const lista = S.cfg.mediosPago.includes(medio) ? S.cfg.mediosPago : [medio, ...S.cfg.mediosPago];
  const alCambiar = e => {
    if (e.target.id === 'cpFecha') fecha = e.target.value;
    else if (e.target.id === 'cpMonto') monto = e.target.value;
    else if (e.target.id === 'cpMedio') medio = e.target.value;
  };
  const m = $('#modal'); m.addEventListener('input', alCambiar); m.addEventListener('change', alCambiar);
  const ok = await modal({
    titulo: 'Registrar pago a cuenta',
    html: `<p><b>${esc(c.cliente)}</b>${c.circuito ? ' · ' + esc(c.circuito) : ''}<br>Total ${fm(totalCuenta(c))} · pagado ${fm(pagadoCta(c))} · <b>saldo ${fm(saldo)}</b></p>
      <div class="form"><label>Fecha del pago <input id="cpFecha" type="date" value="${fecha}"></label>
      <label>Importe que entrega <input id="cpMonto" type="text" inputmode="decimal" autocomplete="off" value="${esc(monto)}"></label>
      <label>Método de pago <select id="cpMedio">${lista.map(v => `<option ${v === medio ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label></div>`,
    botones: [{ t: 'Cancelar', v: false }, { t: 'Registrar pago', v: true, cls: 'primary' }]
  });
  m.removeEventListener('input', alCambiar); m.removeEventListener('change', alCambiar);
  if (!ok) return;
  const n = numGasto(monto);
  if (!(n > 0)) return toast('Escribí el importe del pago', 'bad');
  if (n > saldo + 0.005) return toast(`El pago no puede superar el saldo (${fm(saldo)})`, 'bad');
  (c.pagos = c.pagos || []).push({ id: uid(), fecha: fecha || hoyISO(), monto: redondeo(n), medio });
  c.actualizada = new Date().toISOString();
  clearTimeout(tGuardarCta);
  await guardar('cuentas');
  renderLineasCta();
  toast(saldoCta(c) > 0.005 ? `Pago registrado · saldo ${fm(saldoCta(c))}` : 'Pago registrado · cuenta saldada', 'ok');
}

async function quitarPagoCta(pid) {
  const c = cuentaSel(), p = c && (c.pagos || []).find(x => x.id === pid); if (!p || esVendedor()) return;
  if (!await confirmar('Quitar pago', `<p>Se quita el pago de ${fm(p.monto)} del ${fechaDeISO(p.fecha)} (${esc(p.medio)}).</p>`, 'Quitar', 'danger')) return;
  c.pagos = c.pagos.filter(x => x !== p);
  clearTimeout(tGuardarCta);
  await guardar('cuentas'); renderLineasCta(); toast('Pago quitado');
}

function ticketCuenta(c) {
  return {
    titulo: 'CUENTA CORRIENTE', estadoCuenta: true, nro: 'CC', archivo: 'cuenta_' + norm(c.cliente).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
    fecha: new Date().toISOString(), cliente: c.cliente, circuito: c.circuito || '', vendedor: S.cfg.vendedor,
    items: porFecha(c.items).map(x => ({ c: x.c, d: x.d, q: x.q, pu: x.pu, f: x.f })), total: totalCuenta(c),
    pagos: (c.pagos || []).map(p => ({ ...p }))
  };
}

function finalizarCuenta() {
  const c = cuentaSel(); if (!c) return;
  if (!c.items.length) return toast('La cuenta no tiene productos', 'bad');
  clearTimeout(tGuardarCta); guardar('cuentas');
  verTicket(ticketCuenta(c));
  S.ctaSel = null; renderCuentas();
}

async function cerrarCuenta() {
  const c = cuentaSel(); if (!c) return;
  if (!c.items.length) return toast('La cuenta no tiene productos', 'bad');
  if (c.items.some(x => !(x.q > 0))) return toast('Hay productos con cantidad 0', 'bad');
  if (c.items.some(x => !(x.pu > 0))) return toast('Hay productos sin precio: ingresalo antes de cerrar', 'bad');
  let vend = S.cfg.vendedor, cond = S.cfg.condiciones.includes('Cta Cte') ? 'Cta Cte' : S.cfg.condicion, medio = S.cfg.medio;
  const sel = (id, titulo, lista, valor) => `<label>${titulo}<select id="${id}">${(lista.includes(valor) ? lista : [valor, ...lista])
    .map(v => `<option ${v === valor ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`;
  const alCambiar = e => {
    if (e.target.id === 'ctaVend') vend = e.target.value;
    else if (e.target.id === 'ctaCond') cond = e.target.value;
    else if (e.target.id === 'ctaMedio') medio = e.target.value;
  };
  const m = $('#modal'); m.addEventListener('change', alCambiar);
  const ok = await modal({
    titulo: 'Cerrar cuenta y hacer remito',
    html: `<p><b>${esc(c.cliente)}</b>${c.circuito ? ' · ' + esc(c.circuito) : ''}<br>${c.items.length} producto${c.items.length === 1 ? '' : 's'} · <b>${fm(totalCuenta(c))}</b>${pagadoCta(c) ? `<br>Pagado ${fm(pagadoCta(c))} · saldo <b>${fm(saldoCta(c))}</b>` : ''}</p>
      <p class="nota">Se genera el remito ${esc(S.cfg.prefijoRemito + S.cfg.siguienteRemito)} con todo lo cargado y la cuenta deja de estar abierta.</p>
      <div class="form">${sel('ctaVend', 'Vendedor', S.cfg.vendedores, vend)}${sel('ctaCond', 'Condición', S.cfg.condiciones, cond)}${pagadoCta(c) ? '' : sel('ctaMedio', 'Medio de pago', S.cfg.mediosPago, medio)}</div>`,
    botones: [{ t: 'Cancelar', v: false }, { t: 'Cerrar y hacer remito', v: true, cls: 'primary' }]
  });
  m.removeEventListener('change', alCambiar);
  if (!ok) return;
  const remito = S.cfg.siguienteRemito;
  const venta = {
    id: uid(), remito, nro: S.cfg.prefijoRemito + remito, fecha: new Date().toISOString(),
    cliente: c.cliente, circuito: c.circuito || '', vendedor: vend, condicion: cond, medio,
    items: porFecha(c.items).map(x => ({ c: x.c, d: x.d, q: x.q, pu: x.pu, lista: x.manual ? 'manual' : x.lista, f: x.f })),
    total: totalCuenta(c), anulada: false, exportada: false
  };
  if ((c.pagos || []).length) venta.pagos = c.pagos.map(x => ({ ...x }));
  clearTimeout(tGuardarCta);
  S.ventas.push(venta);
  S.cfg.siguienteRemito = remito + 1;
  S.cuentas = S.cuentas.filter(x => x !== c); S.ctaSel = null;
  calcularVendidos();
  await guardar('ventas', 'cfg', 'cuentas');
  renderCuentas(); renderEstado(); renderBadge();
  beep(true);
  toast(`Cuenta cerrada · remito ${venta.nro} · ${fm(venta.total)}${venta.pagos ? ' · saldo ' + fm(resumenPagos(venta).saldo) : ''}`, 'ok');
  verTicket(venta);
}

async function editarCuenta() {
  const c = cuentaSel(); if (!c) return;
  let cli = c.cliente, cir = c.circuito || '';
  const alEscribir = e => { if (e.target.id === 'ctaEdCli') cli = e.target.value; else if (e.target.id === 'ctaEdCir') cir = e.target.value; };
  const m = $('#modal'); m.addEventListener('input', alEscribir);
  const ok = await modal({
    titulo: 'Cambiar cliente o circuito',
    html: `<div class="form"><label>Cliente<input id="ctaEdCli" type="text" list="dlClientes" autocomplete="off" value="${esc(c.cliente)}"></label>
      <label>Circuito<input id="ctaEdCir" type="text" list="dlCircuitos" autocomplete="off" value="${esc(c.circuito || '')}"></label></div>`,
    botones: [{ t: 'Cancelar', v: false }, { t: 'Guardar', v: true, cls: 'primary' }]
  });
  m.removeEventListener('input', alEscribir);
  if (!ok) return;
  cli = cli.trim(); cir = cir.trim();
  if (!cli) return toast('El cliente no puede quedar vacío', 'bad');
  c.cliente = cli; c.circuito = cir;
  if (cir && !(S.cfg.circuitos || []).some(x => claveCta(x) === claveCta(cir))) S.cfg.circuitos = [...(S.cfg.circuitos || []), cir];
  await guardar('cuentas', 'cfg'); renderCuentas(); toast('Cuenta actualizada', 'ok');
}

async function borrarCuenta() {
  const c = cuentaSel(); if (!c) return;
  if (c.items.length && esVendedor()) return toast('Solo el administrador puede eliminar una cuenta con productos', 'bad');
  const aviso = (c.items.length ? `<p>Se descartan los ${c.items.length} productos cargados (${fm(totalCuenta(c))}) y vuelven al stock. No se genera ningún remito.</p>` : '')
    + (pagadoCta(c) ? `<p><b>Atención:</b> también se pierden los pagos registrados (${fm(pagadoCta(c))}).</p>` : '');
  if (!await confirmar('Eliminar cuenta', `<p>¿Eliminar la cuenta de <b>${esc(c.cliente)}</b>${c.circuito ? ' (' + esc(c.circuito) + ')' : ''}?</p>${aviso}`, 'Eliminar', 'danger')) return;
  clearTimeout(tGuardarCta);
  S.cuentas = S.cuentas.filter(x => x !== c); S.ctaSel = null;
  calcularVendidos(); await guardar('cuentas');
  renderCuentas(); toast('Cuenta eliminada');
}

/* ================= gastos ================= */
// Una compra/gasto = fecha de compra + nº de remito + categoria + detalle + importe total + vencimiento (+ circuito, responsable).
// Se le van registrando pagos (cada uno con su fecha, importe y metodo de pago): el saldo es importe menos lo pagado.
// Se guardan en este dispositivo y se exportan a un CSV (gastos_...) que la macro del Excel agrega a la hoja Gastos
// (una fila por compra). El nro (G...) es el numero propio con el que la macro reconoce las compras ya cargadas.
// "sync" = el Excel ya tiene la compra con sus pagos actuales; cualquier cambio lo vuelve a poner en false.
const CATEGORIAS_GASTO = ['Combustible', 'Flete', 'Peajes', 'Comida', 'Alquiler', 'Sueldos', 'Impuestos', 'Servicios', 'Mantenimiento', 'Varios'];
const mesISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const numGasto = s => parseFloat(String(s ?? '').trim().replace(',', '.'));
const categoriasGasto = () => {
  const m = new Map();
  for (const c of [...CATEGORIAS_GASTO, ...(S.cfg.categoriasGasto || [])]) m.set(claveCta(c), c);
  return [...m.values()].sort((a, b) => a.localeCompare(b));
};
function nroGasto() {
  let n;
  do { n = 'G' + sello().replace('_', '') + Math.random().toString(36).slice(2, 5).toUpperCase(); } while (S.gastos.some(g => g.nro === n));
  return n;
}
function enPeriodo(fecha, p) {
  if (!fecha) return false;
  if (p === 'todo') return true;
  if (p === 'hoy') return fecha === hoyISO();
  if (p === 'sem') { const d = new Date(); d.setDate(d.getDate() - 6); return fecha >= `${mesISO(d)}-${pad(d.getDate())}`; }
  if (p === 'mes') return fecha.slice(0, 7) === mesISO(new Date());
  if (p === 'mesant') { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return fecha.slice(0, 7) === mesISO(d); }
  return true;
}
const sumarPares = pares => {
  const m = new Map();
  for (const [k, v] of pares) m.set(k || 'Sin dato', redondeo((m.get(k || 'Sin dato') || 0) + v));
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const pagadoDe = g => redondeo((g.pagos || []).reduce((a, p) => a + p.monto, 0));
const saldoDe = g => Math.max(0, redondeo(g.monto - pagadoDe(g)));
const diasA = iso => Math.round((new Date(iso + 'T00:00:00') - new Date(hoyISO() + 'T00:00:00')) / 86400000);
const ordenGasto = (a, b) => b.fecha.localeCompare(a.fecha) || String(b.creado).localeCompare(String(a.creado));
function estadoGasto(g) {
  if (saldoDe(g) <= 0.005) return { k: 'ok', t: 'Pagada' };
  if (g.vence) {
    const d = diasA(g.vence);
    if (d < 0) return { k: 'bad', t: `Vencida hace ${-d} día${d === -1 ? '' : 's'}` };
    if (d === 0) return { k: 'warn', t: 'Vence hoy' };
    if (d <= 7) return { k: 'warn', t: `Vence en ${d} día${d === 1 ? '' : 's'}` };
  }
  return { k: '', t: pagadoDe(g) > 0 ? 'Pago parcial' : 'Pendiente' };
}
// Version anterior: cada pago era un gasto aparte (los parciales se agrupaban por "ref"). Se pasan al formato de compra con pagos.
function migrarGastos() {
  if (!S.gastos.some(g => !Array.isArray(g.pagos))) return false;
  const nuevos = [], grupos = new Map();
  for (const g of S.gastos) {
    if (Array.isArray(g.pagos)) { nuevos.push(g); continue; }
    const pago = { id: uid(), fecha: g.fecha, monto: g.monto, medio: g.medio };
    const base = { id: g.id, nro: g.nro, creado: g.creado, fecha: g.fecha, remito: '', categoria: g.categoria, detalle: g.detalle || '', vence: '', circuito: g.circuito || '', pago: g.pago, sync: false };
    if (g.ref && g.total > 0) {
      let c = grupos.get(g.ref);
      if (!c) { c = { ...base, nro: g.ref, monto: g.total, pagos: [] }; grupos.set(g.ref, c); nuevos.push(c); }
      c.pagos.push(pago); if (g.fecha < c.fecha) c.fecha = g.fecha;
    } else nuevos.push({ ...base, monto: g.monto, pagos: [pago] });
  }
  S.gastos = nuevos;
  return true;
}

function renderGastos() {
  if (esVendedor()) return;
  $('#dlCategorias').innerHTML = categoriasGasto().map(c => `<option value="${esc(c)}">`).join('');
  opciones($('#gPagoMedio'), S.cfg.mediosPago, $('#gPagoMedio').value || S.cfg.medio);
  opciones($('#gQuien'), S.cfg.vendedores, $('#gQuien').value || S.cfg.vendedor);
  $('#dlCircuitos').innerHTML = (S.cfg.circuitos || []).map(x => `<option value="${esc(x)}">`).join('');
  if (!$('#gFecha').value) $('#gFecha').value = hoyISO();
  $('#gPeriodo').value = S.gPeriodo;
  const edit = !!S.gEdit;
  $('#gTitulo').textContent = edit ? 'Editar compra o gasto' : 'Nueva compra o gasto';
  $('#btnGastoGuardar').textContent = edit ? 'GUARDAR CAMBIOS' : 'GUARDAR';
  $('#btnGastoCancelar').hidden = !edit;
  $('#gBloquePago').hidden = edit;

  // resumen del periodo: compras por fecha de compra, pagos por fecha de pago
  const compras = S.gastos.filter(g => enPeriodo(g.fecha, S.gPeriodo));
  const pagosPer = S.gastos.flatMap(g => (g.pagos || []).filter(p => enPeriodo(p.fecha, S.gPeriodo)).map(p => ({ ...p, categoria: g.categoria })));
  const fila = ([k, v]) => `<div class="kv"><span>${esc(k)}</span><b>${fm(v)}</b></div>`;
  const pendientes = S.gastos.filter(g => saldoDe(g) > 0.005);
  const debe = redondeo(pendientes.reduce((a, g) => a + saldoDe(g), 0));
  const vencido = redondeo(pendientes.filter(g => g.vence && diasA(g.vence) < 0).reduce((a, g) => a + saldoDe(g), 0));
  const sinSync = S.gastos.filter(g => !g.sync).length;
  $('#gResumen').innerHTML = `
    <div class="kv"><span>Compras en el período (${compras.length})</span><b>${fm(redondeo(compras.reduce((a, g) => a + g.monto, 0)))}</b></div>
    <div class="total"><span>Pagado en el período</span><b>${fm(redondeo(pagosPer.reduce((a, p) => a + p.monto, 0)))}</b></div>`
    + (compras.length ? `<h3 class="sub-t">Compras por categoría</h3>${sumarPares(compras.map(g => [g.categoria, g.monto])).map(fila).join('')}` : '')
    + (pagosPer.length ? `<h3 class="sub-t">Pagado por método</h3>${sumarPares(pagosPer.map(p => [p.medio, p.monto])).map(fila).join('')}` : '')
    + `<div class="kv"><span>Pendientes de pasar al Excel</span><b>${sinSync}</b></div>`;

  // pendientes de pago (todas las fechas), primero los que vencen antes
  const sal = [...pendientes].sort((a, b) => (a.vence || '9999').localeCompare(b.vence || '9999') || a.fecha.localeCompare(b.fecha));
  $('#gSaldosPanel').hidden = !sal.length;
  $('#gSaldos').innerHTML = sal.map(g => {
    const e = estadoGasto(g);
    return `<div class="item"><div class="t"><b>${esc(g.categoria)}${g.detalle ? ' · ' + esc(g.detalle) : ''}</b>
      <small>${g.remito ? 'Remito ' + esc(g.remito) + ' · ' : ''}${g.vence ? 'vence ' + fechaDeISO(g.vence) : 'sin vencimiento'}${pagadoDe(g) > 0 ? ' · pagado ' + fm(pagadoDe(g)) : ''}</small>
      <span class="chip ${e.k}">${esc(e.t)}</span></div>
      <div class="r"><b>Falta ${fm(saldoDe(g))}</b><button type="button" class="btn-mini ok" data-act="gasto-pago" data-id="${esc(g.id)}">Registrar pago</button></div></div>`;
  }).join('')
    + `<div class="kv"><span>Total adeudado</span><b>${fm(debe)}</b></div>`
    + (vencido > 0 ? `<div class="kv"><span>De eso, vencido</span><b>${fm(vencido)}</b></div>` : '');

  const el = $('#listaGastos');
  if (!S.gastos.length) { el.innerHTML = '<p class="vacio">Todavía no cargaste compras ni gastos.</p>'; return; }
  if (!compras.length) { el.innerHTML = '<p class="vacio">No hay compras en este período.</p>'; return; }
  el.innerHTML = [...compras].sort(ordenGasto).map(g => {
    const e = estadoGasto(g), s = saldoDe(g);
    const pagos = (g.pagos || []).map(p => `<div class="lin"><span>${fechaDeISO(p.fecha)} · ${esc(p.medio)}</span><span>${fm(p.monto)} <button type="button" class="btn-mini" data-act="gasto-quitar" data-id="${esc(g.id)}" data-p="${esc(p.id)}">Quitar</button></span></div>`).join('');
    return `
    <details class="venta">
      <summary><div><b>${esc(g.categoria)}</b>${g.detalle ? ' · ' + esc(g.detalle) : ''}<br><small class="muted">Compra ${fechaDeISO(g.fecha)}${g.remito ? ' · Remito ' + esc(g.remito) : ''}${g.vence ? ' · vence ' + fechaDeISO(g.vence) : ''}${g.circuito ? ' · ' + esc(g.circuito) : ''}${g.sync ? ' · en el Excel' : ''}</small><br>
        <span class="chip ${e.k}">${esc(e.t)}</span>${s > 0.005 && pagadoDe(g) > 0 ? ` <small class="muted">pagado ${fm(pagadoDe(g))} · falta ${fm(s)}</small>` : ''}</div>
        <div class="s-der"><b>${fm(g.monto)}</b></div></summary>
      ${pagos || '<p class="nota">Sin pagos registrados.</p>'}
      <div class="acc">
        ${s > 0.005 ? `<button type="button" class="btn primary" data-act="gasto-pago" data-id="${esc(g.id)}">Registrar pago</button>` : ''}
        <button type="button" class="btn" data-act="gasto-editar" data-id="${esc(g.id)}">Editar</button>
        <button type="button" class="btn danger" data-act="gasto-borrar" data-id="${esc(g.id)}">Eliminar</button></div>
    </details>`;
  }).join('');
}

function limpiarFormGasto() {
  S.gEdit = null;
  for (const id of ['gRemito', 'gMonto', 'gVence', 'gCategoria', 'gDetalle', 'gPagoFecha', 'gPagoMonto']) $('#' + id).value = '';
}

async function guardarGasto() {
  if (esVendedor()) return;
  const monto = numGasto($('#gMonto').value);
  if (!(monto > 0)) { toast('Escribí el importe', 'bad'); return $('#gMonto').focus(); }
  const g0 = S.gEdit ? S.gastos.find(x => x.id === S.gEdit) : null;
  const datos = {
    fecha: $('#gFecha').value || hoyISO(), remito: $('#gRemito').value.trim(), categoria: $('#gCategoria').value.trim() || 'Varios',
    detalle: $('#gDetalle').value.trim(), monto: redondeo(monto), vence: $('#gVence').value || '',
    circuito: $('#gCircuito').value.trim(), pago: $('#gQuien').value
  };
  if (datos.vence && datos.vence < datos.fecha) { toast('El vencimiento es anterior a la fecha de compra', 'bad'); return $('#gVence').focus(); }
  let avisoExcel = '';
  if (g0) {
    if (datos.monto + 0.005 < pagadoDe(g0)) { toast(`El importe no puede ser menor a lo ya pagado (${fm(pagadoDe(g0))})`, 'bad'); return $('#gMonto').focus(); }
    avisoExcel = g0.sync ? ' · ya estaba en el Excel: corregí también esa fila' : '';
    Object.assign(g0, datos); g0.sync = false;
  } else {
    const pagos = [], pf = $('#gPagoFecha').value, pmTxt = $('#gPagoMonto').value.trim();
    if (pf || pmTxt) {
      const pm = pmTxt ? numGasto(pmTxt) : datos.monto;
      if (!(pm > 0)) { toast('Escribí el importe pagado', 'bad'); return $('#gPagoMonto').focus(); }
      if (pm > datos.monto + 0.005) { toast('Lo pagado no puede ser más que el importe', 'bad'); return $('#gPagoMonto').focus(); }
      pagos.push({ id: uid(), fecha: pf || hoyISO(), monto: redondeo(pm), medio: $('#gPagoMedio').value });
    }
    S.gastos.push({ id: uid(), nro: nroGasto(), creado: new Date().toISOString(), sync: false, pagos, ...datos });
  }
  if (!categoriasGasto().some(c => claveCta(c) === claveCta(datos.categoria))) S.cfg.categoriasGasto = [...(S.cfg.categoriasGasto || []), datos.categoria];
  if (datos.circuito && !(S.cfg.circuitos || []).some(x => claveCta(x) === claveCta(datos.circuito))) S.cfg.circuitos = [...(S.cfg.circuitos || []), datos.circuito];
  limpiarFormGasto();
  await guardar('gastos', 'cfg');
  renderGastos();
  toast((g0 ? 'Cambios guardados' : 'Guardado') + avisoExcel, 'ok');
}

function editarGasto(id) {
  const g = S.gastos.find(x => x.id === id); if (!g || esVendedor()) return;
  S.gEdit = id;
  $('#gFecha').value = g.fecha; $('#gRemito').value = g.remito || ''; $('#gMonto').value = String(g.monto).replace('.', ','); $('#gVence').value = g.vence || '';
  $('#gCategoria').value = g.categoria; $('#gDetalle').value = g.detalle || ''; $('#gCircuito').value = g.circuito || '';
  renderGastos();
  if (g.pago) $('#gQuien').value = g.pago;
  window.scrollTo(0, 0);
}

// Dialogo para sumar un pago a una compra: fecha, importe (propone el saldo) y metodo.
async function registrarPago(id) {
  const g = S.gastos.find(x => x.id === id); if (!g || esVendedor()) return;
  const saldo = saldoDe(g);
  if (saldo <= 0.005) return toast('Esta compra ya está pagada');
  let fecha = hoyISO(), monto = String(saldo).replace('.', ','), medio = S.cfg.medio;
  const lista = S.cfg.mediosPago.includes(medio) ? S.cfg.mediosPago : [medio, ...S.cfg.mediosPago];
  const alCambiar = e => {
    if (e.target.id === 'pgFecha') fecha = e.target.value;
    else if (e.target.id === 'pgMonto') monto = e.target.value;
    else if (e.target.id === 'pgMedio') medio = e.target.value;
  };
  const m = $('#modal'); m.addEventListener('input', alCambiar); m.addEventListener('change', alCambiar);
  const ok = await modal({
    titulo: 'Registrar pago',
    html: `<p><b>${esc(g.categoria)}</b>${g.detalle ? ' · ' + esc(g.detalle) : ''}<br>Importe ${fm(g.monto)} · pagado ${fm(pagadoDe(g))} · <b>falta ${fm(saldo)}</b></p>
      <div class="form"><label>Fecha de pago <input id="pgFecha" type="date" value="${fecha}"></label>
      <label>Importe que pagás <input id="pgMonto" type="text" inputmode="decimal" autocomplete="off" value="${esc(monto)}"></label>
      <label>Método de pago <select id="pgMedio">${lista.map(v => `<option ${v === medio ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label></div>`,
    botones: [{ t: 'Cancelar', v: false }, { t: 'Registrar pago', v: true, cls: 'primary' }]
  });
  m.removeEventListener('input', alCambiar); m.removeEventListener('change', alCambiar);
  if (!ok) return;
  const n = numGasto(monto);
  if (!(n > 0)) return toast('Escribí el importe del pago', 'bad');
  if (n > saldo + 0.005) return toast(`El pago no puede superar lo que falta (${fm(saldo)})`, 'bad');
  (g.pagos = g.pagos || []).push({ id: uid(), fecha: fecha || hoyISO(), monto: redondeo(n), medio });
  g.sync = false;
  await guardar('gastos');
  renderGastos();
  toast(saldoDe(g) > 0.005 ? `Pago registrado · falta ${fm(saldoDe(g))}` : 'Pago registrado · compra pagada', 'ok');
}

async function quitarPago(id, pid) {
  const g = S.gastos.find(x => x.id === id), p = g && (g.pagos || []).find(x => x.id === pid); if (!p || esVendedor()) return;
  if (!await confirmar('Quitar pago', `<p>Se quita el pago de ${fm(p.monto)} del ${fechaDeISO(p.fecha)} (${esc(p.medio)}).</p>${g.sync ? '<p>La compra ya estaba en el Excel: corregí también esa fila.</p>' : ''}`, 'Quitar', 'danger')) return;
  g.pagos = g.pagos.filter(x => x !== p); g.sync = false;
  await guardar('gastos');
  renderGastos(); toast('Pago quitado');
}

async function borrarGasto(id) {
  const g = S.gastos.find(x => x.id === id); if (!g || esVendedor()) return;
  const aviso = g.sync ? '<p>Esta compra ya estaba en el Excel: si querés sacarla, borrá también esa fila a mano en la hoja Gastos.</p>' : '';
  if (!await confirmar('Eliminar compra', `<p>Se elimina <b>${esc(g.categoria)}</b> del ${fechaDeISO(g.fecha)} por ${fm(g.monto)} con sus pagos. No se puede deshacer.</p>${aviso}`, 'Eliminar', 'danger')) return;
  S.gastos = S.gastos.filter(x => x !== g);
  if (S.gEdit === id) limpiarFormGasto();
  await guardar('gastos');
  renderGastos(); toast('Eliminado');
}

// Una fila por compra. Los pagos nuevos de una compra ya exportada actualizan su fila en el Excel (la macro no pisa lo que cargaste a mano).
async function exportarGastos(soloPend) {
  if (esVendedor()) return;
  const gs = S.gastos.filter(g => !soloPend || !g.sync);
  if (!gs.length) return toast(soloPend ? 'No hay nada pendiente de pasar al Excel' : 'No hay compras para exportar', 'bad');
  const filas = [...gs].sort((a, b) => a.fecha.localeCompare(b.fecha) || String(a.creado).localeCompare(String(b.creado))).map(g => {
    const ps = [...(g.pagos || [])].sort((a, b) => a.fecha.localeCompare(b.fecha));
    const medios = [...new Set(ps.map(p => p.medio))];
    return [g.nro, fechaDeISO(g.fecha), g.remito || '', g.categoria, g.detalle || '', dec(g.monto), g.vence ? fechaDeISO(g.vence) : '',
      ps.length ? fechaDeISO(ps[ps.length - 1].fecha) : '', ps.length ? (medios.length === 1 ? medios[0] : 'VARIOS') : '',
      ps.length ? dec(pagadoDe(g)) : '', g.pago || '', g.circuito || '', ps.map(p => `${fechaDeISO(p.fecha)} ${dec(p.monto)} ${p.medio}`).join(' | ')];
  });
  const ok = await entregar([{ nombre: `gastos_${sello()}.csv`, tipo: 'text/csv',
    texto: csv(['Id Gasto', 'Fecha Compra', 'Remito', 'Categoria', 'Detalle', 'Importe', 'Vencimiento', 'Fecha Pago', 'Medio Pago', 'Pagado', 'Responsable', 'Circuito', 'Pagos'], filas) }]);
  if (ok) { gs.forEach(g => { g.sync = true; }); await guardar('gastos'); renderGastos(); toast(`${gs.length} compra${gs.length === 1 ? '' : 's'} exportada${gs.length === 1 ? '' : 's'}`, 'ok'); }
}

/* ================= faltantes y pedidos al proveedor ================= */
const MOTIVOS_FAL = { reponer: 'Reponer', cliente: 'Cliente' };
const ESTADOS_FAL = { pendiente: 'Pendiente', pedido: 'En pedido', hecho: 'Hecho' };
const fechaDiaMes = iso => { const d = new Date(iso); return isNaN(d) ? '' : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };

// producto elegido por codigo o codigo de barras
function elegirFaltante(texto) {
  const t = String(texto || '').trim().replace(/^\*+|\*+$/g, '').toUpperCase();
  if (!t) return;
  const p = S.porBarras.get(t) || S.porCodigo.get(t);
  if (!p) { beep(false); toast(`No se encontró "${t}". Si no está en la lista, tocá ANOTAR para anotarlo como texto.`, 'bad'); return; }
  beep(true);
  S.falProd = p; $('#scanFal').value = '';
  renderFalElegido();
}
function renderFalElegido() {
  const p = S.falProd;
  $('#falElegido').innerHTML = p
    ? `<div class="item"><div class="t"><b>${esc(p.d)}</b><small>${esc(p.c)}${p.u ? ' · Ubic. ' + esc(p.u) : ''}</small></div><div class="r">${chipStock(p)}<button type="button" class="btn-mini" data-act="fal-limpiar">Quitar</button></div></div>`
    : '<p class="nota">Buscá el producto arriba. Si no está en la lista, escribí qué falta en ese mismo campo y tocá ANOTAR.</p>';
}
function limpiarFormFaltante() {
  S.falProd = null; $('#scanFal').value = ''; $('#falCant').value = '1'; $('#falNota').value = '';
  ocultarSug(); renderFalElegido();
}
async function anotarFaltante() {
  const p = S.falProd, libre = p ? '' : $('#scanFal').value.trim();
  if (!p && !libre) return toast('Buscá un producto o escribí qué falta', 'bad');
  const cant = Number(String($('#falCant').value).replace(',', '.'));
  if (!(cant > 0)) return toast('La cantidad tiene que ser mayor a 0', 'bad');
  const motivo = $('#falMotivo').value, nota = $('#falNota').value.trim();
  const cod = p ? p.c : '', desc = p ? p.d : libre;
  const igual = motivo === 'reponer' && !nota && S.faltantes.find(f => f.estado === 'pendiente' && f.motivo === 'reponer' && !f.nota
    && (cod ? f.cod === cod : !f.cod && norm(f.desc) === norm(desc)));
  if (igual) { igual.cant = redondeo(igual.cant + cant); toast(`Ya estaba anotado: ahora ${cantidad(igual.cant)}`, 'ok'); }
  else {
    S.faltantes.unshift({ id: uid(), creado: new Date().toISOString(), cod, desc, cant, motivo, nota, estado: 'pendiente', pedido: null, quien: S.cfg.vendedor });
    toast('Anotado', 'ok');
  }
  await guardar('faltantes');
  limpiarFormFaltante(); renderFaltantes();
}

function filaFaltante(x) {
  const p = x.cod ? S.porCodigo.get(x.cod) : null;
  const stock = p ? chipStock(p) : '';
  const chipE = `<span class="chip ${x.estado === 'hecho' ? 'ok' : x.estado === 'pedido' ? 'warn' : 'bad'}">${ESTADOS_FAL[x.estado]}</span>`;
  const chipM = `<span class="chip ${x.motivo === 'cliente' ? 'warn' : 'neu'}">${MOTIVOS_FAL[x.motivo]}</span>`;
  const sub = [x.cod, x.nota, fechaDiaMes(x.creado)].filter(Boolean).map(esc).join(' · ');
  const hecho = x.estado === 'hecho';
  return `<div class="item fal ${hecho ? 'hecha' : ''}">
    <input type="checkbox" class="fal-chk solo-admin" data-act="fal-sel" data-id="${esc(x.id)}" ${S.falSel.has(x.id) ? 'checked' : ''} ${hecho ? 'disabled' : ''} aria-label="Marcar para el pedido">
    <div class="t"><b>${esc(x.desc)}</b><small>${sub}</small>
      <div class="fal-chips">${chipM}${chipE}${stock}</div>
      <div class="fal-acc">
        <button type="button" class="btn-mini ok" data-act="fal-hecho" data-id="${esc(x.id)}">${hecho ? 'Reabrir' : 'Hecho'}</button>
        <button type="button" class="btn-mini ok" data-act="fal-editar" data-id="${esc(x.id)}">Editar</button>
        <button type="button" class="btn-mini" data-act="fal-borrar" data-id="${esc(x.id)}">Borrar</button>
      </div></div>
    <div class="r"><b class="fal-cant">&times;${cantidad(x.cant)}</b></div></div>`;
}
function actualizarBotonPedido() {
  const n = S.falSel.size, b = $('#btnArmarPedido');
  b.textContent = n ? `Armar pedido (${n})` : 'Armar pedido';
  b.disabled = !n;
}
function renderFaltantes() {
  renderFalElegido();
  const f = S.falFiltro;
  $('#falFiltro').value = f;
  const cuenta = e => S.faltantes.filter(x => x.estado === e).length;
  $('#falResumen').textContent = `${cuenta('pendiente')} pendientes · ${cuenta('pedido')} en pedido · ${cuenta('hecho')} hechos`;
  for (const id of [...S.falSel]) { const x = S.faltantes.find(y => y.id === id); if (!x || x.estado === 'hecho') S.falSel.delete(id); }
  const lista = S.faltantes.filter(x => f === 'todos' || x.estado === f);
  $('#listaFaltantes').innerHTML = lista.length ? lista.map(filaFaltante).join('') : '<p class="nota">No hay faltantes en esta vista.</p>';
  actualizarBotonPedido();
  const peds = [...S.pedidos].sort((a, b) => b.creado.localeCompare(a.creado)).slice(0, 20);
  $('#listaPedidos').innerHTML = peds.length ? peds.map(p => `<div class="item fal">
    <div class="t"><b>${esc(p.nro)} · ${esc(p.proveedor || 'Sin proveedor')}</b><small>${fechaDiaMes(p.creado)} · ${p.items.length} ${p.items.length === 1 ? 'producto' : 'productos'}</small>
      <div class="fal-acc">
        <button type="button" class="btn-mini ok" data-act="ped-compartir" data-id="${esc(p.id)}">Compartir</button>
        ${p.estado === 'enviado' ? `<button type="button" class="btn-mini ok" data-act="ped-recibido" data-id="${esc(p.id)}">Recibido</button>` : ''}
        <button type="button" class="btn-mini" data-act="ped-borrar" data-id="${esc(p.id)}">Borrar</button>
      </div></div>
    <div class="r"><span class="chip ${p.estado === 'recibido' ? 'ok' : 'warn'}">${p.estado === 'recibido' ? 'Recibido' : 'Enviado'}</span></div></div>`).join('')
    : '<p class="nota">Todavía no armaste pedidos. Marcá faltantes y tocá "Armar pedido".</p>';
}

async function editarFaltante(id) {
  const x = S.faltantes.find(y => y.id === id); if (!x) return;
  let cant = x.cant, motivo = x.motivo, nota = x.nota || '';
  const p = modal({
    titulo: 'Editar faltante',
    html: `<p><b>${esc(x.desc)}</b></p><div class="form">
      <label>Cantidad <input id="feCant" type="number" min="0" step="any" value="${x.cant}"></label>
      <label>Motivo <select id="feMotivo"><option value="reponer" ${x.motivo === 'reponer' ? 'selected' : ''}>Reponer stock</option><option value="cliente" ${x.motivo === 'cliente' ? 'selected' : ''}>Pedido de cliente</option></select></label>
      <label>Cliente o nota <input id="feNota" type="text" value="${esc(nota)}" autocomplete="off"></label></div>`,
    botones: [{ t: 'Cancelar', v: false }, { t: 'Guardar', v: true, cls: 'primary' }]
  });
  const m = $('#modal');
  const leer = () => { cant = Number(String($('#feCant').value).replace(',', '.')); motivo = $('#feMotivo').value; nota = $('#feNota').value.trim(); };
  m.oninput = leer; m.onchange = leer;
  const r = await p; m.oninput = null; m.onchange = null;
  if (!r) return;
  if (!(cant > 0)) return toast('La cantidad tiene que ser mayor a 0', 'bad');
  x.cant = cant; x.motivo = motivo; x.nota = nota;
  await guardar('faltantes'); renderFaltantes(); toast('Cambios guardados', 'ok');
}
async function alternarHechoFaltante(id) {
  const x = S.faltantes.find(y => y.id === id); if (!x) return;
  if (x.estado === 'hecho') { x.estado = 'pendiente'; x.pedido = null; }
  else { x.estado = 'hecho'; S.falSel.delete(x.id); }
  await guardar('faltantes'); renderFaltantes();
}
async function borrarFaltante(id) {
  const x = S.faltantes.find(y => y.id === id); if (!x) return;
  if (!await confirmar('Borrar faltante', `<p>${esc(x.desc)} (${cantidad(x.cant)})</p><p>Se borra de la lista.</p>`, 'Borrar', 'danger')) return;
  S.faltantes = S.faltantes.filter(y => y.id !== id); S.falSel.delete(id);
  await guardar('faltantes'); renderFaltantes(); toast('Borrado');
}

// texto del pedido: junta los renglones del mismo producto
function lineasPedido(items) {
  const m = new Map();
  for (const x of items) {
    const k = x.cod || norm(x.desc);
    const e = m.get(k); if (e) e.cant = redondeo(e.cant + x.cant); else m.set(k, { cod: x.cod, desc: x.desc, cant: x.cant });
  }
  return [...m.values()];
}
function textoPedido(lineas, prov, nota) {
  const l = [`PEDIDO - Rep Kart - ${fechaDeISO(hoyISO())}`];
  if (prov) l.push(`Proveedor: ${prov}`);
  if (nota) l.push(nota);
  l.push('');
  for (const x of lineas) l.push(`${cantidad(x.cant)} x ${x.cod ? x.cod + ' - ' : ''}${x.desc}`);
  return l.join('\n');
}
async function compartirTexto(texto, titulo) {
  try {
    if (navigator.share) { await navigator.share({ title: titulo, text: texto }); return true; }
    await navigator.clipboard.writeText(texto); toast('Pedido copiado'); return true;
  } catch (err) {
    if (err && err.name === 'AbortError') return false;
    toast('No se pudo compartir', 'bad'); return false;
  }
}
async function copiarTexto(texto) {
  try { await navigator.clipboard.writeText(texto); toast('Pedido copiado'); return true; }
  catch { toast('No se pudo copiar', 'bad'); return false; }
}
async function armarPedido() {
  const items = S.faltantes.filter(x => S.falSel.has(x.id) && x.estado !== 'hecho');
  if (!items.length) return toast('Marcá los faltantes que van en el pedido', 'bad');
  const lineas = lineasPedido(items);
  let prov = '', nota = '';
  const nombres = [...new Set(S.proveedores.map(p => p.n))].sort((a, b) => a.localeCompare(b));
  const prev = () => { $('#pdPrev').textContent = textoPedido(lineas, prov, nota); };
  const p = modal({
    titulo: 'Armar pedido',
    html: `<div class="form">
      <label>Proveedor <input id="pdProv" type="text" list="dlProvPed" autocomplete="off" placeholder="Elegí o escribí el nombre"></label>
      <datalist id="dlProvPed">${nombres.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      <label>Nota para el proveedor (opcional) <input id="pdNota" type="text" autocomplete="off"></label></div>
      <p class="sub-t">Vista previa · ${lineas.length} ${lineas.length === 1 ? 'producto' : 'productos'}</p><pre id="pdPrev" class="pd-prev"></pre>`,
    botones: [{ t: 'Cancelar', v: false }, { t: 'Copiar', v: 'copiar' }, { t: 'Compartir', v: 'compartir', cls: 'primary' }]
  });
  const m = $('#modal');
  m.oninput = e => {
    if (e.target.id === 'pdProv') prov = e.target.value.trim();
    else if (e.target.id === 'pdNota') nota = e.target.value.trim();
    prev();
  };
  prev();
  const r = await p; m.oninput = null;
  if (!r) return;
  const texto = textoPedido(lineas, prov, nota);
  const ok = r === 'copiar' ? await copiarTexto(texto) : await compartirTexto(texto, 'Pedido Rep Kart');
  if (!ok) return;
  const n = Math.max(0, ...S.pedidos.map(x => x.n || 0)) + 1;
  const ped = { id: uid(), n, nro: 'PED-' + String(n).padStart(3, '0'), creado: new Date().toISOString(), proveedor: prov, nota, items: lineas, texto, estado: 'enviado' };
  S.pedidos.push(ped);
  for (const x of items) { x.estado = 'pedido'; x.pedido = ped.id; }
  S.falSel.clear();
  await guardar('faltantes', 'pedidos'); renderFaltantes();
  toast(`Pedido ${ped.nro} guardado`, 'ok');
}
async function compartirPedido(id) {
  const p = S.pedidos.find(x => x.id === id); if (!p) return;
  await compartirTexto(p.texto, 'Pedido Rep Kart');
}
async function pedidoRecibido(id) {
  const p = S.pedidos.find(x => x.id === id); if (!p) return;
  const fs = S.faltantes.filter(x => x.pedido === id && x.estado === 'pedido');
  if (!await confirmar('Pedido recibido', `<p>${esc(p.nro)}${p.proveedor ? ' · ' + esc(p.proveedor) : ''}</p><p>${fs.length} ${fs.length === 1 ? 'faltante pasa' : 'faltantes pasan'} a Hecho.</p>`, 'Recibido')) return;
  for (const x of fs) x.estado = 'hecho';
  p.estado = 'recibido'; p.recibido = new Date().toISOString();
  await guardar('faltantes', 'pedidos'); renderFaltantes(); toast('Pedido recibido', 'ok');
}
async function borrarPedido(id) {
  const p = S.pedidos.find(x => x.id === id); if (!p) return;
  const fs = S.faltantes.filter(x => x.pedido === id && x.estado === 'pedido');
  if (!await confirmar('Borrar pedido', `<p>${esc(p.nro)}${p.proveedor ? ' · ' + esc(p.proveedor) : ''}</p><p>${fs.length ? `${fs.length} ${fs.length === 1 ? 'faltante vuelve' : 'faltantes vuelven'} a Pendiente.` : 'Los faltantes ya hechos no cambian.'}</p>`, 'Borrar', 'danger')) return;
  for (const x of fs) { x.estado = 'pendiente'; x.pedido = null; }
  S.pedidos = S.pedidos.filter(x => x.id !== id);
  await guardar('faltantes', 'pedidos'); renderFaltantes(); toast('Pedido borrado');
}
/* ================= ingreso de mercaderia ================= */
const hoyISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fechaDeISO = s => { const [y, m, d] = String(s).split('-'); return `${d}/${m}/${y}`; };
const nombreProveedor = id => { const p = S.proveedores.find(x => x.i === id); return p ? p.n : (id ? `Proveedor ${id}` : 'Sin proveedor'); };

function buscarIngreso(texto) {
  if (esVendedor()) return;
  const t = String(texto || '').trim().replace(/^\*+|\*+$/g, '').toUpperCase();
  if (!t) return;
  const p = S.porBarras.get(t) || S.porCodigo.get(t);
  if (!p) { S.ingCurrent = null; renderCardIng(); beep(false); toast(`No se encontró "${t}"`, 'bad'); return; }
  beep(true);
  S.ingCurrent = p; S.ingQty = 1;
  renderCardIng();
}

function renderCardIng() {
  const el = $('#cardIng'), p = S.ingCurrent;
  if (!p) { el.innerHTML = '<div class="card nada">Escaneá el producto que llegó</div>'; return; }
  el.innerHTML = `<div class="card">
    <div class="card-h">${imgProd(p, 'thumb-lg')}<div class="card-t"><div class="code">${esc(p.c)}</div><div class="desc">${esc(p.d)}</div>${ubicacion(p)}</div>${chipStock(p)}</div>
    <div class="row" style="margin-top:12px">
      <div class="stepper"><button type="button" data-act="ing-card-q" data-d="-1" aria-label="Menos">&minus;</button>
        <input type="number" id="ingCardQty" min="1" step="any" value="${S.ingQty}" aria-label="Cantidad recibida">
        <button type="button" data-act="ing-card-q" data-d="1" aria-label="Más">+</button></div>
      <button type="button" class="btn primary big" data-act="ing-agregar">Agregar al ingreso</button>
    </div></div>`;
}

function agregarIngreso(p, q) {
  if (esVendedor()) return;
  q = Number(q) > 0 ? Number(q) : 1;
  const ex = S.ingCart.find(x => x.c === p.c);
  if (ex) ex.q = redondeo(ex.q + q); else S.ingCart.push({ c: p.c, d: p.d, q });
  const sel = $('#ingProveedor');
  if (!sel.value && p.v) sel.value = String(p.v);
  S.ingCurrent = null; S.ingQty = 1;
  toast(`Agregado: ${p.c}`, 'ok');
  renderCardIng(); renderLineasIng();
  if (matchMedia('(pointer:fine)').matches) $('#scanIng').focus();
}

function renderLineasIng() {
  $('#ingCount').textContent = S.ingCart.length ? `(${S.ingCart.length})` : '';
  const el = $('#ingLineas');
  if (!S.ingCart.length) { el.innerHTML = '<p class="vacio">Todavía no agregaste productos.</p>'; return; }
  el.innerHTML = S.ingCart.map((x, i) => `
    <div class="line">
      <div class="l-info"><b>${esc(x.d)}</b><small>${esc(x.c)} · stock ahora ${cantidad(disponible(x.c))}${(S.porCodigo.get(x.c) || {}).u ? ' · Ubic. ' + esc(S.porCodigo.get(x.c).u) : ''}</small></div>
      <div class="l-ctl">
        <div class="stepper sm"><button type="button" data-act="ing-q" data-i="${i}" data-d="-1" aria-label="Menos">&minus;</button>
          <input type="number" inputmode="decimal" min="0" step="any" value="${x.q}" data-f="iq" data-i="${i}" aria-label="Cantidad">
          <button type="button" data-act="ing-q" data-i="${i}" data-d="1" aria-label="Más">+</button></div>
      </div>
      <button type="button" class="x" data-act="ing-del" data-i="${i}" aria-label="Quitar">&times;</button>
    </div>`).join('');
}

function limpiarIngreso() {
  S.ingCart = []; S.ingCurrent = null; S.ingQty = 1;
  $('#ingNro').value = '';
  renderCardIng(); renderLineasIng();
}

async function confirmarIngreso() {
  if (esVendedor()) return;
  if (!S.ingCart.length) return toast('Agregá productos al ingreso', 'bad');
  if (S.ingCart.some(x => !(x.q > 0))) return toast('Hay productos con cantidad 0', 'bad');
  const prov = Number($('#ingProveedor').value) || null;
  const ing = {
    id: uid(), fecha: $('#ingFecha').value || hoyISO(), proveedor: prov, nro: $('#ingNro').value.trim(),
    items: S.ingCart.map(x => ({ c: x.c, d: x.d, q: x.q })), anulado: false, exportado: false, creado: new Date().toISOString()
  };
  S.ingresos.push(ing);
  S.cfg.ultProveedor = prov;
  calcularVendidos();
  await guardar('ingresos', 'cfg');
  limpiarIngreso();
  beep(true);
  toast(`Ingreso registrado: ${ing.items.length} producto${ing.items.length === 1 ? '' : 's'}`, 'ok');
  renderIngreso(); renderEstado();
}

function renderIngreso() {
  const sel = $('#ingProveedor');
  const actual = sel.value || (S.cfg.ultProveedor ? String(S.cfg.ultProveedor) : '');
  sel.innerHTML = '<option value="">(sin proveedor)</option>' +
    [...S.proveedores].sort((a, b) => a.n.localeCompare(b.n)).map(p => `<option value="${p.i}">${esc(p.n)}</option>`).join('');
  sel.value = actual;
  if (!$('#ingFecha').value) $('#ingFecha').value = hoyISO();
  renderCardIng(); renderLineasIng(); renderHistorialIng();
}

function renderHistorialIng() {
  const act = S.ingresos.filter(g => !g.anulado), pend = act.filter(g => !g.exportado);
  const bj = S.bajas.filter(b => b.tipo === 'ingreso' && !b.exportada);
  $('#resumenIng').innerHTML = `
    <div class="kv"><span>Ingresos guardados en este dispositivo</span><b>${act.length}</b></div>
    <div class="kv"><span>Pendientes de exportar</span><b>${pend.length}</b></div>` + (bj.length
    ? `<div class="kv"><span>Anulaciones para borrar del Excel (se exportan desde Ventas)</span><b>${bj.length}</b></div>` : '');
  const el = $('#listaIng');
  if (!S.ingresos.length) { el.innerHTML = '<p class="vacio">Todavía no hay ingresos.</p>'; return; }
  el.innerHTML = [...S.ingresos].reverse().map(g => `
    <details class="venta ${g.anulado ? 'anulada' : ''}">
      <summary><div><b>${fechaDeISO(g.fecha)}</b> · ${esc(nombreProveedor(g.proveedor))}${g.nro ? ' · ' + esc(g.nro) : ''}<br>
        <small class="muted">${g.items.length} producto${g.items.length === 1 ? '' : 's'}${g.anulado ? ' · ANULADO' + (g.anuladoPost ? ' (ya estaba exportado: anularlo también en el Excel)' : '') : (g.exportado ? ' · exportado' : '')}</small></div>
        <div class="s-der">${g.anulado ? '' : `<button type="button" class="btn-mini" data-act="ing-anular" data-id="${esc(g.id)}">Anular</button>`}</div></summary>
      ${g.items.map(i => `<div class="lin"><span>${cantidad(i.q)} × ${esc(i.c)} <small class="muted">${esc(i.d)}</small></span></div>`).join('')}
    </details>`).join('');
}

async function anularIngreso(id) {
  const g = S.ingresos.find(x => x.id === id); if (!g || g.anulado || esVendedor()) return;
  const aviso = g.exportado
    ? '<p>Este ingreso ya se había exportado: después podés exportar las anulaciones (en la pestaña Ventas) y la macro lo borra también del Excel.</p>' : '';
  if (!await confirmar('Anular ingreso', `<p>Se anula el ingreso del ${fechaDeISO(g.fecha)}: se descuenta del stock lo que había sumado y no queda ningún registro.</p>${aviso}`, 'Anular', 'danger')) return;
  quitarIngreso(g);
  calcularVendidos(); await guardar('ingresos', 'bajas');
  renderHistorialIng(); renderEstado(); toast('Ingreso anulado');
}
function quitarIngreso(g) {
  if (g.exportado) {
    S.bajas.push({ id: uid(), tipo: 'ingreso', nro: g.nro || '', proveedor: g.proveedor || null, fecha: g.fecha, exportada: false,
      items: g.items.map(i => ({ c: i.c, q: i.q })) });
  }
  S.ingresos = S.ingresos.filter(x => x !== g);
}

// CSV de anulaciones: la macro borra del Excel las filas de estas ventas e ingresos
async function exportarBajas() {
  if (esVendedor()) return;
  const pend = S.bajas.filter(b => !b.exportada);
  if (!pend.length) return toast('No hay anulaciones pendientes', 'bad');
  const filas = [];
  for (const b of pend) {
    if (b.tipo === 'venta') b.items.forEach((it, i) => filas.push(['VENTA', b.remito, '', fechaCorta(b.fecha), it.c, dec(it.q), i === 0 ? dec(b.total) : '']));
    else b.items.forEach(it => filas.push(['INGRESO', b.nro || '', b.proveedor || '', fechaDeISO(b.fecha), it.c, dec(it.q), '']));
  }
  const ok = await entregar([{ nombre: `anulaciones_${sello()}.csv`, tipo: 'text/csv',
    texto: csv(['Tipo', 'Nro. Documento', 'Proveedor', 'Fecha', 'Codigo Producto', 'Cantidad', 'Importe'], filas) }]);
  if (ok) { pend.forEach(b => { b.exportada = true; }); await guardar('bajas'); renderVentas(); toast(`${pend.length} anulaciones exportadas`, 'ok'); }
}

// Ventas e ingresos que quedaron marcados como anulados en versiones anteriores: se sacan de la lista.
function migrarAnuladas() {
  const v0 = S.ventas.length, g0 = S.ingresos.length;
  S.ventas.filter(v => v.anulada).forEach(quitarVenta);
  S.ingresos.filter(g => g.anulado).forEach(quitarIngreso);
  if (S.ventas.length !== v0 || S.ingresos.length !== g0) { calcularVendidos(); guardar('ventas', 'ingresos', 'bajas'); }
}

async function exportarIngresos(soloPend) {
  if (esVendedor()) return;
  const gs = S.ingresos.filter(g => !g.anulado && (!soloPend || !g.exportado));
  if (!gs.length) return toast('No hay ingresos para exportar', 'bad');
  if (!soloPend && !await confirmar('Exportar todos los ingresos', '<p>Si alguno ya lo cargaste en el Excel, se va a duplicar. Usá esta opción solo si perdiste el archivo anterior.</p>', 'Exportar')) return;
  const filas = [];
  for (const g of gs) for (const it of g.items) filas.push([g.nro, g.proveedor || '', fechaDeISO(g.fecha), it.c, dec(it.q)]);
  const ok = await entregar([{ nombre: `entradas_${sello()}.csv`, tipo: 'text/csv', texto: csv(['Nro. Documento', 'Proveedor', 'Fecha', 'Codigo Producto', 'Cantidad'], filas) }]);
  if (ok) { gs.forEach(g => { g.exportado = true; }); await guardar('ingresos'); renderHistorialIng(); toast(`${gs.length} ingreso${gs.length === 1 ? '' : 's'} exportado${gs.length === 1 ? '' : 's'}`, 'ok'); }
}

/* ================= exportar ================= */
const celda = v => { v = String(v ?? ''); return /[;"\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const csv = (cab, filas) => '﻿' + [cab, ...filas].map(f => f.map(celda).join(';')).join('\r\n') + '\r\n';
const dec = n => String(redondeo(n)).replace('.', ',');
const sello = () => { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`; };

// Pregunta que hacer con el archivo: compartir, elegir una carpeta (si el navegador lo permite) o guardar en Descargas.
async function entregar(archivos) {
  const files = archivos.map(a => new File([a.blob || a.texto], a.nombre, { type: a.tipo }));
  const nombres = archivos.map(a => esc(a.etiqueta || a.nombre));
  const puedeCompartir = !!(navigator.canShare && navigator.canShare({ files }));
  const puedeCarpeta = typeof window.showDirectoryPicker === 'function';
  const botones = [{ t: 'Cancelar', v: 'x' }];
  if (puedeCompartir) botones.push({ t: 'Compartir…', v: 'compartir' });
  if (puedeCarpeta) botones.push({ t: 'Elegir carpeta…', v: 'carpeta', cls: 'primary' });
  botones.push({ t: 'Guardar en Descargas', v: 'descargar', cls: puedeCarpeta ? '' : 'primary' });
  const r = await modal({
    titulo: files.length > 1 ? 'Guardar archivos' : 'Guardar archivo', botones,
    html: `<p>${nombres.join('<br>')}</p>` + (puedeCarpeta ? '' :
      '<p class="nota">Para elegir en qué carpeta se guarda: en Chrome abrí el menú ⋮ → Configuración → Descargas y activá "Preguntar dónde guardar los archivos". También podés usar Compartir y mandarlo a Drive u otra app.</p>')
  });
  if (!r || r === 'x') return false;
  if (r === 'compartir') {
    try { await navigator.share({ files, title: 'RK Ventas' }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  } else if (r === 'carpeta') {
    try {
      const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
      for (const f of files) {
        const h = await dir.getFileHandle(f.name, { create: true });
        const w = await h.createWritable(); await w.write(f); await w.close();
      }
      toast('Guardado en la carpeta elegida', 'ok');
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
      toast('No se pudo guardar en esa carpeta: se guarda en Descargas', 'bad');
    }
  }
  descargarArchivos(files);
  toast('Guardado en la carpeta de Descargas', 'ok');
  return true;
}

function descargarArchivos(files) {
  files.forEach((f, i) => setTimeout(() => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }, i * 400));
  return true;
}

// ZIP minimo (sin compresion: los JPG ya estan comprimidos). Compatible con Windows y con Expand-Archive.
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = u8 => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
async function crearZip(items) {
  const enc = new TextEncoder(), partes = [], central = []; let offset = 0;
  const d = new Date(), dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const a of items) {
    const data = new Uint8Array(await a.blob.arrayBuffer()), name = enc.encode(a.nombre), crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosT, true); lh.setUint16(12, dosD, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    partes.push(lh.buffer, name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosT, true); ch.setUint16(14, dosD, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
    central.push(ch.buffer, name);
    offset += 30 + name.length + data.length;
  }
  const csize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(4, 0, true); end.setUint16(6, 0, true);
  end.setUint16(8, items.length, true); end.setUint16(10, items.length, true); end.setUint32(12, csize, true); end.setUint32(16, offset, true); end.setUint16(20, 0, true);
  return new Blob([...partes, ...central, end.buffer], { type: 'application/zip' });
}

// MEDIO PAGO del LibroVentas: con pagos parciales se detalla cada uno (fecha, importe y medio) y, si queda, el saldo.
function medioExport(v) {
  const rp = resumenPagos(v); if (!rp) return v.medio;
  const l = rp.pagos.map(p => `${diaMesISO(p.fecha)} $ ${dec(p.monto)} ${p.medio}`);
  if (rp.saldo > 0.005) l.push('saldo $ ' + dec(rp.saldo));
  return l.join(' | ');
}

async function exportar(soloPendientes) {
  const vs = S.ventas.filter(v => !v.anulada && (!soloPendientes || !v.exportada));
  if (!vs.length) return toast('No hay ventas para exportar', 'bad');
  const sal = [], lib = [];
  for (const v of vs) {
    const f = fechaCorta(v.fecha);
    for (const it of v.items) sal.push([v.nro, f, dec(it.q), it.c, v.cliente, v.vendedor, dec(it.pu), it.lista === 'manual' ? 'Manual' : nombreLista(it.lista), v.circuito || '']);
    lib.push([v.remito, f, v.cliente, dec(v.total), v.vendedor, v.condicion, medioExport(v), v.circuito || '']);
  }
  const s = sello();
  const archivos = [
    { nombre: `salidas_${s}.csv`, tipo: 'text/csv', texto: csv(['Nro. Documento', 'Fecha', 'Cantidad', 'Codigo Producto', 'Cliente', 'Vendedor', 'Precio Unitario', 'Lista', 'Circuito'], sal) },
    { nombre: `libroventas_${s}.csv`, tipo: 'text/csv', texto: csv(['REMITO', 'FECHA', 'CLIENTE', 'IMPORTE', 'vendedor', 'Condicion de Venta', 'MEDIO PAGO', 'Circuito'], lib) }
  ];
  // Un ticket (imagen JPG) por cada venta, todos juntos en un solo ZIP (varios archivos sueltos pueden perderse al guardar).
  // La macro del Excel abre el ZIP y copia los tickets a la carpeta Tickets de la PC.
  toast('Preparando tickets...');
  const tickets = [];
  for (const v of vs) {
    try {
      const cv = await ticketCanvas(v);
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
      if (blob) tickets.push({ nombre: `ticket_${v.nro}.jpg`, blob });
    } catch { /* si un ticket falla, igual se exportan los datos */ }
  }
  if (tickets.length) {
    archivos.push({ nombre: `tickets_${s}.zip`, tipo: 'application/zip', blob: await crearZip(tickets),
      etiqueta: `tickets_${s}.zip (${tickets.length} ticket${tickets.length === 1 ? '' : 's'})` });
  }
  const ok = await entregar(archivos);
  if (ok) { vs.forEach(v => { v.exportada = true; }); await guardar('ventas'); renderVentas(); renderBadge(); toast(`${vs.length} ventas exportadas`, 'ok'); }
}

async function respaldo() {
  const obj = { tipo: 'respaldo', fecha: new Date().toISOString(), cfg: S.cfg, ventas: S.ventas, ingresos: S.ingresos, bajas: S.bajas, cuentas: S.cuentas, gastos: S.gastos, faltantes: S.faltantes, pedidos: S.pedidos, proveedores: S.proveedores, productos: S.productos, clientes: S.clientes, meta: S.meta };
  const lim = obj.productos.map(({ _q, ...p }) => p);
  obj.productos = lim;
  if (await entregar([{ nombre: `respaldo_rk_${sello()}.json`, tipo: 'application/json', texto: JSON.stringify(obj) }])) toast('Respaldo creado', 'ok');
}

/* ================= importar datos ================= */
async function importar(obj) {
  if (obj && obj.tipo === 'imagenes' && obj.imagenes && typeof obj.imagenes === 'object') {
    S.imagenes = obj.imagenes;
    await DB.set('imagenes', S.imagenes);
    renderTodo();
    return toast(`Imágenes cargadas: ${Object.keys(S.imagenes).length}`, 'ok');
  }
  if (obj && obj.tipo === 'respaldo') {
    if (!await confirmar('Restaurar respaldo', '<p>Se reemplazan todos los datos y ventas de este dispositivo por los del respaldo.</p>', 'Restaurar', 'danger')) return;
    S.productos = obj.productos || []; S.clientes = obj.clientes || []; S.ventas = obj.ventas || []; S.meta = obj.meta || null;
    S.ingresos = obj.ingresos || []; S.bajas = obj.bajas || []; S.proveedores = obj.proveedores || [];
    S.cuentas = obj.cuentas || []; S.ctaSel = null;
    S.gastos = obj.gastos || []; S.gEdit = null; migrarGastos();
    S.faltantes = obj.faltantes || []; S.pedidos = obj.pedidos || []; S.falSel.clear();
    Object.assign(S.cfg, obj.cfg || {});
  } else if (obj && Array.isArray(obj.productos) && obj.productos.length) {
    let mantener = false;
    const bajasPend = S.bajas.filter(b => !b.exportada).length;
    const locales = S.ventas.filter(v => !v.anulada).length + S.ingresos.filter(g => !g.anulado).length + bajasPend;
    if (locales) {
      const r = await modal({
        titulo: 'Ventas e ingresos locales', botones: [
          { t: 'Cancelar', v: 'x' }, { t: 'Mantenerlos', v: 'mantener' }, { t: 'Borrarlos', v: 'borrar', cls: 'primary' }],
        html: `<p>Hay <b>${locales}</b> ventas, ingresos o anulaciones guardados en este dispositivo.</p>
          ${bajasPend ? `<p><b>Atención:</b> ${bajasPend} ${bajasPend === 1 ? 'anulación todavía no se pasó' : 'anulaciones todavía no se pasaron'} al Excel. Si elegís Borrarlos, esas ventas o ingresos seguirán en el Excel y habrá que borrarlos a mano. Conviene cancelar, exportar las anulaciones y correr la macro primero.</p>` : ''}
          <p><b>Borrarlos</b> si ya están cargados en el Excel (los datos nuevos ya los incluyen).<br>
          <b>Mantenerlos</b> si todavía no los pasaste: se seguirán sumando y descontando del stock.</p>`
      });
      if (!r || r === 'x') return;
      mantener = r === 'mantener';
    }
    S.productos = obj.productos; S.clientes = obj.clientes || [];
    S.meta = { generado: obj.generado, origen: obj.origen, importado: new Date().toISOString() };
    for (const k of ['vendedores', 'condiciones', 'mediosPago']) if (Array.isArray(obj[k]) && obj[k].length) S.cfg[k] = obj[k];
    if (obj.prefijoRemito) S.cfg.prefijoRemito = obj.prefijoRemito;
    const sig = Number(obj.siguienteRemito) || 1;
    S.cfg.siguienteRemito = mantener ? Math.max(sig, S.cfg.siguienteRemito) : sig;
    if (Array.isArray(obj.proveedores)) S.proveedores = obj.proveedores;
    if (!mantener) { S.ventas = []; S.ingresos = []; S.bajas = []; }
  } else {
    return toast('El archivo no tiene el formato esperado', 'bad');
  }
  indexar(); calcularVendidos();
  S.cart = []; S.current = null; S.ingCart = []; S.ingCurrent = null;
  await guardar('productos', 'clientes', 'ventas', 'ingresos', 'bajas', 'cuentas', 'gastos', 'faltantes', 'pedidos', 'proveedores', 'meta', 'cfg');
  poblarFormulario(); renderTodo();
  toast(`Datos cargados: ${S.productos.length} productos`, 'ok');
}

/* ================= datos / preferencias ================= */
function renderDatos() {
  const m = S.meta;
  $('#infoDatos').innerHTML = `
    <div class="kv"><span>Versión de la app</span><b>${VERSION_APP}</b></div>
    <div class="kv"><span>Productos</span><b>${S.productos.length}</b></div>
    <div class="kv"><span>Productos con ubicación</span><b>${S.productos.filter(p => p.u).length}</b></div>
    <div class="kv"><span>Productos con imagen</span><b>${S.productos.filter(p => S.imagenes[p.c]).length}</b></div>
    <div class="kv"><span>Clientes</span><b>${S.clientes.length}</b></div>
    <div class="kv"><span>Datos generados</span><b>${m && m.generado ? esc(m.generado) : '-'}</b></div>
    <div class="kv"><span>Importados</span><b>${m && m.importado ? fechaHora(m.importado) : '-'}</b></div>
    <div class="kv"><span>Origen</span><b>${m && m.origen ? esc(m.origen) : '-'}</b></div>`;
  $('#autoAgregar').checked = !!S.cfg.autoAgregar;
  $('#ticketAuto').checked = S.cfg.ticketAuto !== false;  $('#prefijo').value = S.cfg.prefijoRemito;
  $('#nroRemito').value = S.cfg.siguienteRemito;
  $('#btnInstalar').hidden = !S.instalar;
}

function opciones(sel, lista, valor) {
  const l = lista.includes(valor) || !valor ? lista : [valor, ...lista];
  sel.innerHTML = l.map(v => `<option ${v === valor ? 'selected' : ''}>${esc(v)}</option>`).join('');
}
function poblarFormulario() {
  opciones($('#vendedor'), S.cfg.vendedores, S.cfg.vendedor);
  opciones($('#condicion'), S.cfg.condiciones, S.cfg.condicion);
  opciones($('#medio'), S.cfg.mediosPago, S.cfg.medio);
  $('#dlClientes').innerHTML = S.clientes.map(c => `<option value="${esc(c)}">`).join('');
  $('#dlCircuitos').innerHTML = (S.cfg.circuitos || []).map(x => `<option value="${esc(x)}">`).join('');
  $('#circuito').value = S.cfg.circuitoActual || '';
}

function renderEstado() {
  const e = $('#estado');
  if (!S.productos.length) { e.textContent = 'Sin datos'; e.className = 'pill sin'; return; }
  e.textContent = (esVendedor() ? 'Vendedor · ' : '') + (navigator.onLine ? '' : 'Sin conexión · ') + `${S.productos.length} productos`;
  e.className = 'pill' + (navigator.onLine ? '' : ' off') + (esVendedor() ? ' vend' : '');
}
function renderTodo() {
  $('#sinDatos').hidden = S.productos.length > 0;
  renderEstado(); renderBadge(); renderListaSel(); renderCard(); renderCart(); renderSeguridad();
  if (S.vista === 'cuentas') renderCuentas();
  if (S.vista === 'gastos') renderGastos();
  if (S.vista === 'faltantes') renderFaltantes();
  if (S.vista === 'productos') renderProductos();
  if (S.vista === 'ventas') renderVentas();
  if (S.vista === 'ingreso') renderIngreso();
  if (S.vista === 'datos') renderDatos();
}

/* ================= camara ================= */
const Cam = { stream: null, timer: null, det: null };
async function abrirCamara() {
  if (!('BarcodeDetector' in window)) return toast('Este navegador no lee códigos con la cámara. Usá un lector o escribí el código.', 'bad');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('La cámara no está disponible (se necesita https).', 'bad');
  try {
    Cam.det = new BarcodeDetector({ formats: await BarcodeDetector.getSupportedFormats() });
    Cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const v = $('#camVideo'); v.srcObject = Cam.stream; await v.play();
    $('#camara').hidden = false;
    Cam.timer = setInterval(async () => {
      try {
        const r = await Cam.det.detect(v);
        if (r.length) { const val = r[0].rawValue; cerrarCamara(); procesarEscaneo(val); }
      } catch { /* frame no listo */ }
    }, 180);
  } catch (e) {
    cerrarCamara();
    toast('No se pudo abrir la cámara: ' + (e.name === 'NotAllowedError' ? 'permiso denegado' : e.message), 'bad');
  }
}
function cerrarCamara() {
  clearInterval(Cam.timer); Cam.timer = null;
  if (Cam.stream) Cam.stream.getTracks().forEach(t => t.stop());
  Cam.stream = null; $('#camara').hidden = true;
}

/* ================= PIN y bloqueo ================= */
const PIN_MIN = 4, PIN_MAX = 8, PIN_ITER = 150000, ESPERA_BASE = 30000, ESPERA_MAX = 900000;
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hayCrypto = () => !!(window.crypto && crypto.subtle);

async function derivarPin(pin, salt, iter) {
  const clave = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, clave, 256);
}
async function crearRegistroPin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: b64(salt), iter: PIN_ITER, largo: pin.length, hash: b64(await derivarPin(pin, salt, PIN_ITER)) };
}
async function verificarRegistro(reg, pin) {
  return b64(await derivarPin(pin, unb64(reg.salt), reg.iter)) === reg.hash;
}
const verificarPin = pin => verificarRegistro(S.pin, pin);
const esperaRestante = () => Math.max(0, S.intentos.hasta - Date.now());

// valida contra el PIN de administrador (o el de vendedor, salvo soloAdmin) y aplica la espera creciente tras 5 errores seguidos
async function validarPinGuardado(pin, soloAdmin = false) {
  if (esperaRestante() > 0) return { ok: false, msg: '', espera: esperaRestante() };
  let modo = null;
  if (await verificarPin(pin)) modo = 'admin';
  else if (!soloAdmin && S.pinV && await verificarRegistro(S.pinV, pin)) modo = 'vendedor';
  if (modo) {
    S.modoPendiente = modo;
    S.intentos = { fallos: 0, hasta: 0 }; await DB.set('pinIntentos', S.intentos);
    return { ok: true };
  }
  S.intentos.fallos++;
  let espera = 0;
  if (S.intentos.fallos % 5 === 0) {
    espera = Math.min(ESPERA_BASE * 2 ** (S.intentos.fallos / 5 - 1), ESPERA_MAX);
    S.intentos.hasta = Date.now() + espera;
  }
  await DB.set('pinIntentos', S.intentos);
  const quedan = 5 - (S.intentos.fallos % 5);
  return { ok: false, espera, msg: espera ? '' : `PIN incorrecto. Quedan ${quedan} intento${quedan === 1 ? '' : 's'} antes de una espera.` };
}

/* teclado numerico en pantalla (sirve para bloquear, crear y confirmar el PIN) */
const Pad = { buf: '', cfg: null, fin: null, timer: null, bloq: false, ocupado: false };
function padAbrir(cfg) {
  return new Promise(res => {
    Pad.cfg = cfg; Pad.buf = ''; Pad.fin = res; Pad.ocupado = false;
    $('#bqTitulo').textContent = cfg.titulo;
    padMsg(cfg.msg || '');
    $('#bqCancelar').hidden = !cfg.cancelable;
    $('#bqOlvide').hidden = !cfg.olvide;
    $('#bqHuella').hidden = !cfg.huella;
    $('#bloqueo').hidden = false;
    padPuntos();
    padEspera(cfg.espera || 0);
  });
}
function padCerrar(valor) {
  clearInterval(Pad.timer);
  $('#bloqueo').hidden = true;
  const f = Pad.fin; Pad.fin = null; Pad.cfg = null; Pad.buf = ''; Pad.bloq = false;
  if (f) f(valor);
}
function padMsg(texto, error = false) {
  const m = $('#bqMsg'); m.textContent = texto; m.classList.toggle('err', error);
}
function padPuntos() {
  const n = Pad.cfg.largo || Math.max(PIN_MIN, Pad.buf.length);
  $('#bqPuntos').innerHTML = Array.from({ length: n }, (_, i) => `<i class="${i < Pad.buf.length ? 'on' : ''}"></i>`).join('');
}
function padEspera(ms) {
  clearInterval(Pad.timer);
  const teclas = $('#bqTeclas');
  if (ms <= 0) { Pad.bloq = false; teclas.classList.remove('off'); return; }
  const hasta = Date.now() + ms;
  Pad.bloq = true; teclas.classList.add('off');
  const tick = () => {
    const r = hasta - Date.now();
    if (r <= 0) { clearInterval(Pad.timer); Pad.bloq = false; teclas.classList.remove('off'); padMsg(Pad.cfg ? Pad.cfg.msg || '' : ''); }
    else padMsg(`Demasiados intentos. Esperá ${Math.ceil(r / 1000)} s.`, true);
  };
  tick(); Pad.timer = setInterval(tick, 500);
}
async function padEnviar() {
  if (!Pad.cfg || Pad.bloq || Pad.ocupado || Pad.buf.length < PIN_MIN) return;
  Pad.ocupado = true;
  const pin = Pad.buf;
  const r = Pad.cfg.validar ? await Pad.cfg.validar(pin) : { ok: true };
  Pad.ocupado = false;
  if (!Pad.cfg) return;
  if (r.ok) return padCerrar(pin);
  Pad.buf = ''; padPuntos();
  const pts = $('#bqPuntos'); pts.classList.remove('sacudir'); void pts.offsetWidth; pts.classList.add('sacudir');
  beep(false);
  if (r.espera) padEspera(r.espera);
  if (r.msg) padMsg(r.msg, true);
}
function padTecla(t) {
  if (!Pad.cfg || Pad.bloq || Pad.ocupado) return;
  if (t === 'ok') { padEnviar(); return; }
  if (t === 'del') Pad.buf = Pad.buf.slice(0, -1);
  else if (Pad.buf.length < (Pad.cfg.largo || PIN_MAX)) { Pad.buf += t; if ($('#bqMsg').classList.contains('err')) padMsg(Pad.cfg.msg || ''); }
  padPuntos();
  if (Pad.cfg.largo && Pad.buf.length === Pad.cfg.largo) padEnviar();
}
function padTeclado(e) {
  if ($('#bloqueo').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^\d$/.test(e.key)) padTecla(e.key);
  else if (e.key === 'Backspace') padTecla('del');
  else if (e.key === 'Enter') padTecla('ok');
  else if (e.key === 'Escape') { if (Pad.cfg && Pad.cfg.cancelable) padCerrar(null); }
  else return;
  e.preventDefault();
}

async function bloquear() {
  if (!S.pin || S.bloqueado) return;
  S.bloqueado = true;
  cerrarCamara();
  document.body.classList.add('bloqueado');
  const abierto = padAbrir({ titulo: 'App bloqueada', msg: S.huella ? 'Usá tu huella o ingresá tu PIN' : 'Ingresá tu PIN', largo: S.pin.largo, olvide: true, huella: !!S.huella, espera: esperaRestante(), validar: pin => validarPinGuardado(pin) });
  if (S.huella) desbloquearConHuella();
  await abierto;
  S.bloqueado = false;
  S.ultimaActividad = Date.now();
  S.modo = S.modoPendiente === 'vendedor' ? 'vendedor' : 'admin';
  S.modoPendiente = 'admin';
  document.body.classList.remove('bloqueado');
  aplicarModo();
  if (S.vista === 'venta' && matchMedia('(pointer:fine)').matches) $('#scan').focus();
}
function aplicarModo() {
  document.body.classList.toggle('modo-vendedor', esVendedor());
  if (esVendedor() && (S.vista === 'datos' || S.vista === 'ingreso' || S.vista === 'gastos')) mostrar('venta');
  renderTodo();
}
function revisarInactividad() {
  if (!S.pin || S.bloqueado || !S.cfg.bloqueoMin) return;
  if (Date.now() - S.ultimaActividad > S.cfg.bloqueoMin * 60000) bloquear();
}

async function elegirPinNuevo(titulo, { largo = 0, validarPrimero = null } = {}) {
  const uno = await padAbrir({
    titulo, largo, cancelable: true, validar: validarPrimero,
    msg: largo ? `Elegí un PIN de ${largo} números` : `Elegí un PIN de ${PIN_MIN} a ${PIN_MAX} números`
  });
  if (!uno) return null;
  const dos = await padAbrir({
    titulo: 'Repetí el PIN', msg: 'Ingresalo otra vez para confirmar', largo, cancelable: true,
    validar: async p => (p === uno ? { ok: true } : { ok: false, msg: 'No coincide. Probá de nuevo.' })
  });
  return dos ? uno : null;
}
const pedirPinActual = titulo => padAbrir({
  titulo, msg: 'Ingresá tu PIN de administrador', largo: S.pin.largo, cancelable: true, espera: esperaRestante(),
  validar: pin => validarPinGuardado(pin, true)
});
async function guardarPinNuevo(pin) {
  S.pin = await crearRegistroPin(pin);
  S.intentos = { fallos: 0, hasta: 0 };
  await DB.set('pin', S.pin); await DB.set('pinIntentos', S.intentos);
  S.ultimaActividad = Date.now();
  renderSeguridad();
}
async function activarPin() {
  if (!hayCrypto()) return toast('El PIN necesita una conexión segura (https). Instalá la app desde su dirección https.', 'bad');
  const pin = await elegirPinNuevo('Nuevo PIN');
  if (!pin) return;
  await guardarPinNuevo(pin);
  toast('PIN activado', 'ok');
}
async function cambiarPin() {
  if (!await pedirPinActual('Cambiar PIN')) return;
  const pin = await elegirPinNuevo('PIN nuevo', {
    validarPrimero: S.pinV ? async p => (await verificarRegistro(S.pinV, p) ? { ok: false, msg: 'Tiene que ser distinto al PIN de vendedor.' } : { ok: true }) : null
  });
  if (!pin) return;
  await guardarPinNuevo(pin);
  if (S.pinV && S.pinV.largo !== pin.length) {
    S.pinV = null; await DB.set('pinV', null); renderSeguridad();
    toast('PIN cambiado. Se quitó el PIN de vendedor porque cambió el largo: volvé a crearlo.', 'ok');
  } else toast('PIN cambiado', 'ok');
}
async function quitarPin() {
  if (!await pedirPinActual('Quitar PIN')) return;
  if (!await confirmar('Quitar PIN', '<p>La app dejará de pedir PIN en este dispositivo' + (S.pinV ? ' y también se quita el PIN de vendedor' : '') + '.</p>', 'Quitar', 'danger')) return;
  S.pin = null; S.pinV = null; S.huella = null; S.intentos = { fallos: 0, hasta: 0 };
  await DB.set('pin', null); await DB.set('pinV', null); await DB.set('huella', null); await DB.set('pinIntentos', S.intentos);
  renderSeguridad();
  toast('PIN quitado');
}

async function guardarPinVendedor(pin) {
  S.pinV = await crearRegistroPin(pin);
  await DB.set('pinV', S.pinV);
  renderSeguridad();
}
// crear o cambiar el PIN de vendedor (siempre con el PIN de administrador)
async function activarPinVendedor() {
  if (!S.pin) return;
  if (!await pedirPinActual('PIN de vendedor')) return;
  const pin = await elegirPinNuevo('PIN de vendedor', {
    largo: S.pin.largo,
    validarPrimero: async p => (await verificarPin(p) ? { ok: false, msg: 'Tiene que ser distinto al PIN de administrador.' } : { ok: true })
  });
  if (!pin) return;
  await guardarPinVendedor(pin);
  toast('PIN de vendedor guardado', 'ok');
}
async function quitarPinVendedor() {
  if (!await pedirPinActual('Quitar PIN de vendedor')) return;
  S.pinV = null; await DB.set('pinV', null);
  renderSeguridad();
  toast('PIN de vendedor quitado');
}
/* ----- huella: desbloqueo con el lector del dispositivo (WebAuthn). El PIN sigue siendo el respaldo ----- */
async function huellaDisponible() {
  try { return !!(window.PublicKeyCredential && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); }
  catch { return false; }
}
async function activarHuella() {
  if (!S.pin) return;
  if (!await huellaDisponible()) return toast('Este dispositivo no tiene huella ni bloqueo de pantalla disponible para la app.', 'bad');
  if (!await pedirPinActual('Activar huella')) return;
  try {
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'RK Ventas' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'rk-ventas', displayName: 'RK Ventas' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60000
    } });
    S.huella = { id: b64(cred.rawId) };
    await DB.set('huella', S.huella);
    renderSeguridad();
    toast('Huella activada', 'ok');
  } catch (e) {
    toast(e && e.name === 'NotAllowedError' ? 'No se activó la huella (se canceló o no respondió)' : 'No se pudo activar la huella', 'bad');
  }
}
async function quitarHuella() {
  if (!await pedirPinActual('Quitar huella')) return;
  S.huella = null; await DB.set('huella', null);
  renderSeguridad();
  toast('Huella quitada');
}
let huellaEnCurso = false;
async function desbloquearConHuella() {
  if (!S.huella || huellaEnCurso || !Pad.cfg || !Pad.cfg.huella) return;
  huellaEnCurso = true;
  try {
    await navigator.credentials.get({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: unb64(S.huella.id), transports: ['internal'] }],
      userVerification: 'required', timeout: 60000
    } });
    if (Pad.cfg && Pad.cfg.huella) {
      S.modoPendiente = 'admin';
      S.intentos = { fallos: 0, hasta: 0 }; DB.set('pinIntentos', S.intentos);
      padCerrar('huella');
    }
  } catch { /* cancelada o no reconocida: queda el PIN */ }
  huellaEnCurso = false;
}
async function olvidePin() {
  if (!confirm('Se borrarán TODOS los datos y ventas de este dispositivo y se quitará el PIN.\nLas ventas que no exportaste se pierden.\n\n¿Continuar?')) return;
  if ((prompt('Para confirmar escribí BORRAR') || '').trim().toUpperCase() !== 'BORRAR') return;
  await DB.clear();
  location.reload();
}
function renderSeguridad() {
  const on = !!S.pin;
  $('#segEstado').textContent = on ? `PIN activado (${S.pin.largo} números).` : 'Sin PIN: cualquiera que abra la app puede usarla.';
  $('#btnPinActivar').hidden = on; $('#btnPinCambiar').hidden = !on; $('#btnPinQuitar').hidden = !on;
  $('#lblBloqueo').hidden = !on; $('#bloqueoMin').value = String(S.cfg.bloqueoMin);
  $('#btnBloquear').hidden = !on;
  const hon = !!S.huella;
  $('#segHuella').hidden = !on;
  $('#segHuellaEstado').textContent = hon ? 'Huella activada: desbloquea como administrador. El PIN sigue sirviendo.' : 'Sin huella: se desbloquea solo con el PIN.';
  $('#btnHuellaActivar').hidden = hon; $('#btnHuellaQuitar').hidden = !hon;
  const von = !!S.pinV;
  $('#segVendedor').hidden = !on;
  $('#segVendEstado').textContent = von ? `PIN de vendedor activado (${S.pinV.largo} números).` : 'Sin PIN de vendedor: todos entran como administrador.';
  $('#btnPinVActivar').hidden = von; $('#btnPinVCambiar').hidden = !von; $('#btnPinVQuitar').hidden = !von;
  $('#vendCambiaLista').checked = !!S.cfg.vendedorCambiaLista;
}

/* ================= eventos ================= */
function bind() {
  $('#btnPinActivar').addEventListener('click', activarPin);
  $('#btnPinCambiar').addEventListener('click', cambiarPin);
  $('#btnPinQuitar').addEventListener('click', quitarPin);
  $('#btnHuellaActivar').addEventListener('click', activarHuella);
  $('#btnHuellaQuitar').addEventListener('click', quitarHuella);
  $('#bqHuella').addEventListener('click', desbloquearConHuella);
  $('#btnBloquear').addEventListener('click', bloquear);
  $('#scanIngForm').addEventListener('submit', e => { e.preventDefault(); enviarBusqueda('ingreso'); });
  $('#scanIng').addEventListener('input', () => programarSug('ingreso'));
  $('#scan').addEventListener('input', () => programarSug('venta'));
  $('#btnCamIng').addEventListener('click', abrirCamara);
  $('#scanCtaForm').addEventListener('submit', e => { e.preventDefault(); enviarBusqueda('cuenta'); });
  $('#scanCta').addEventListener('input', () => programarSug('cuenta'));
  $('#btnCamCta').addEventListener('click', abrirCamara);
  $('#btnCtaCrear').addEventListener('click', crearCuenta);
  for (const id of ['#ctaCliente', '#ctaCircuito']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); crearCuenta(); } });
  $('#btnConfirmarIng').addEventListener('click', confirmarIngreso);
  $('#btnLimpiarIng').addEventListener('click', async () => {
    if (S.ingCart.length && !await confirmar('Limpiar ingreso', '<p>Se descartan los productos del ingreso actual.</p>', 'Limpiar', 'danger')) return;
    limpiarIngreso();
  });
  $('#btnPinVActivar').addEventListener('click', activarPinVendedor);
  $('#btnPinVCambiar').addEventListener('click', activarPinVendedor);
  $('#btnPinVQuitar').addEventListener('click', quitarPinVendedor);
  $('#vendCambiaLista').addEventListener('change', e => { S.cfg.vendedorCambiaLista = e.target.checked; guardar('cfg'); });
  $('#bloqueoMin').addEventListener('change', e => { S.cfg.bloqueoMin = Number(e.target.value); guardar('cfg'); });
  $('#bqTeclas').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (b) padTecla(b.dataset.t); });
  $('#bqCancelar').addEventListener('click', () => padCerrar(null));
  $('#bqOlvide').addEventListener('click', olvidePin);
  document.addEventListener('keydown', padTeclado);
  for (const ev of ['pointerdown', 'keydown', 'input']) document.addEventListener(ev, () => { S.ultimaActividad = Date.now(); }, { capture: true, passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) revisarInactividad(); });
  setInterval(revisarInactividad, 10000);

  $('#scanForm').addEventListener('submit', e => { e.preventDefault(); enviarBusqueda('venta'); });
  $('#btnCam').addEventListener('click', abrirCamara);
  $('#btnCamCerrar').addEventListener('click', cerrarCamara);
  $('#btnConfirmar').addEventListener('click', confirmarVenta);
  $('#btnLimpiar').addEventListener('click', async () => {
    if (S.cart.length && !await confirmar('Limpiar venta', '<p>Se descartan los productos de la venta actual.</p>', 'Limpiar', 'danger')) return;
    limpiarVenta();
  });
  $('#circuito').addEventListener('change', e => { S.cfg.circuitoActual = e.target.value.trim(); guardar('cfg'); });
  $('#btnGastoGuardar').addEventListener('click', guardarGasto);
  $('#scanFalForm').addEventListener('submit', e => { e.preventDefault(); enviarBusqueda('faltante'); });
  $('#scanFal').addEventListener('input', () => programarSug('faltante'));
  $('#btnCamFal').addEventListener('click', abrirCamara);
  $('#btnFalAnotar').addEventListener('click', anotarFaltante);
  $('#falFiltro').addEventListener('change', e => { S.falFiltro = e.target.value; renderFaltantes(); });
  $('#btnGastoCancelar').addEventListener('click', () => { limpiarFormGasto(); renderGastos(); });
  $('#gPeriodo').addEventListener('change', e => { S.gPeriodo = e.target.value; renderGastos(); });
  $('#busca').addEventListener('input', renderProductos);
  $('#soloBajo').addEventListener('change', renderProductos);

  for (const [id, clave] of [['vendedor', 'vendedor'], ['condicion', 'condicion'], ['medio', 'medio']]) {
    $('#' + id).addEventListener('change', e => { S.cfg[clave] = e.target.value; guardar('cfg'); });
  }
  $('#autoAgregar').addEventListener('change', e => { S.cfg.autoAgregar = e.target.checked; guardar('cfg'); });
  $('#ticketAuto').addEventListener('change', e => { S.cfg.ticketAuto = e.target.checked; guardar('cfg'); });  $('#prefijo').addEventListener('change', e => { S.cfg.prefijoRemito = e.target.value; guardar('cfg'); });
  $('#nroRemito').addEventListener('change', e => { const n = parseInt(e.target.value, 10); if (n > 0) { S.cfg.siguienteRemito = n; guardar('cfg'); } else e.target.value = S.cfg.siguienteRemito; });

  $('#fileImport').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    let obj;
    try { obj = JSON.parse((await f.text()).replace(/^﻿/, '')); } catch { return toast('El archivo no es un JSON válido', 'bad'); }
    importar(obj);
  });
  $('#btnRespaldo').addEventListener('click', respaldo);
  $('#btnBorrarVentas').addEventListener('click', async () => {
    if (!S.ventas.length && !S.ingresos.length) return toast('No hay ventas ni ingresos locales');
    if (!await confirmar('Borrar ventas e ingresos locales', `<p>Se borran <b>${S.ventas.length}</b> ventas y <b>${S.ingresos.length}</b> ingresos de mercadería de este dispositivo. El stock vuelve al de los datos importados. No se puede deshacer.</p>`, 'Borrar', 'danger')) return;
    S.ventas = []; S.ingresos = []; S.bajas = []; calcularVendidos(); await guardar('ventas', 'ingresos', 'bajas'); renderTodo(); toast('Ventas e ingresos locales borrados');
  });
  $('#btnInstalar').addEventListener('click', async () => {
    if (!S.instalar) return;
    S.instalar.prompt(); await S.instalar.userChoice; S.instalar = null; $('#btnInstalar').hidden = true;
  });

  document.addEventListener('click', e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const a = b.dataset.act, i = +b.dataset.i;
    if (b.tagName === 'A') e.preventDefault();
    if (a === 'tab') mostrar(b.dataset.v);
    else if (a === 'lista') setLista(b.dataset.l);
    else if (a === 'card-q') { S.qty = Math.max(1, redondeo((Number($('#cardQty').value) || 1) + Number(b.dataset.d))); $('#cardQty').value = S.qty; }
    else if (a === 'agregar') { if (S.current) agregar(S.current, Number($('#cardQty').value) || 1); }
    else if (a === 'cart-q') {
      const x = S.cart[i]; if (!x) return;
      x.q = redondeo(x.q + Number(b.dataset.d));
      if (x.q <= 0) S.cart.splice(i, 1);
      renderCart();
    }
    else if (a === 'cart-del') { S.cart.splice(i, 1); renderCart(); }
    else if (a === 'prod') detalleProducto(b.dataset.c);
    else if (a === 'anular') anularVenta(b.dataset.id);
    else if (a === 'ticket') { const v = S.ventas.find(x => x.id === b.dataset.id); if (v) verTicket(v); }
    else if (a === 'exportar') exportar(b.dataset.p === '1');
    else if (a === 'exportar-bajas') exportarBajas();
    else if (a === 'sug') elegirSugerido(b.dataset.d, b.dataset.c);
    else if (a === 'ing-card-q') { S.ingQty = Math.max(1, redondeo((Number($('#ingCardQty').value) || 1) + Number(b.dataset.d))); $('#ingCardQty').value = S.ingQty; }
    else if (a === 'ing-agregar') { if (S.ingCurrent) agregarIngreso(S.ingCurrent, Number($('#ingCardQty').value) || 1); }
    else if (a === 'ing-q') {
      const x = S.ingCart[i]; if (!x) return;
      x.q = redondeo(x.q + Number(b.dataset.d));
      if (x.q <= 0) S.ingCart.splice(i, 1);
      renderLineasIng();
    }
    else if (a === 'ing-del') { S.ingCart.splice(i, 1); renderLineasIng(); }
    else if (a === 'ing-anular') anularIngreso(b.dataset.id);
    else if (a === 'exportar-ing') exportarIngresos(b.dataset.p === '1');
    else if (a === 'cta-abrir') { S.ctaSel = b.dataset.id; S.ctaCurrent = null; S.ctaQty = 1; renderCuentas(); window.scrollTo(0, 0); }
    else if (a === 'cta-volver') { clearTimeout(tGuardarCta); guardar('cuentas'); S.ctaSel = null; renderCuentas(); }
    else if (a === 'cta-card-q') { S.ctaQty = Math.max(1, redondeo((Number($('#ctaCardQty').value) || 1) + Number(b.dataset.d))); $('#ctaCardQty').value = S.ctaQty; }
    else if (a === 'cta-agregar') { if (S.ctaCurrent) agregarCuenta(S.ctaCurrent, Number($('#ctaCardQty').value) || 1); }
    else if (a === 'cta-q') {
      const c = cuentaSel(), x = c && c.items[i]; if (!x) return;
      x.q = redondeo(x.q + Number(b.dataset.d));
      if (x.q <= 0) c.items.splice(i, 1);
      cambioCuenta(); renderLineasCta(); renderCardCta();
    }
    else if (a === 'cta-del') { const c = cuentaSel(); if (!c || !c.items[i]) return; c.items.splice(i, 1); cambioCuenta(); renderLineasCta(); renderCardCta(); }
    else if (a === 'cta-ticket') finalizarCuenta();
    else if (a === 'cta-cerrar') cerrarCuenta();
    else if (a === 'cta-editar') editarCuenta();
    else if (a === 'cta-borrar') borrarCuenta();
    else if (a === 'cta-pagar') registrarPagoCta();
    else if (a === 'cta-pago-quitar') quitarPagoCta(b.dataset.p);
    else if (a === 'gasto-editar') editarGasto(b.dataset.id);
    else if (a === 'gasto-pago') registrarPago(b.dataset.id);
    else if (a === 'gasto-quitar') quitarPago(b.dataset.id, b.dataset.p);
    else if (a === 'gasto-borrar') borrarGasto(b.dataset.id);
    else if (a === 'exportar-gastos') exportarGastos(b.dataset.p === '1');
    else if (a === 'fal-limpiar') { S.falProd = null; renderFalElegido(); }
    else if (a === 'fal-sel') { if (b.checked) S.falSel.add(b.dataset.id); else S.falSel.delete(b.dataset.id); actualizarBotonPedido(); }
    else if (a === 'fal-todos') {
      const vis = S.faltantes.filter(x => x.estado !== 'hecho' && (S.falFiltro === 'todos' || x.estado === S.falFiltro));
      if (vis.length && vis.every(x => S.falSel.has(x.id))) vis.forEach(x => S.falSel.delete(x.id)); else vis.forEach(x => S.falSel.add(x.id));
      renderFaltantes();
    }
    else if (a === 'fal-armar') armarPedido();
    else if (a === 'fal-hecho') alternarHechoFaltante(b.dataset.id);
    else if (a === 'fal-editar') editarFaltante(b.dataset.id);
    else if (a === 'fal-borrar') borrarFaltante(b.dataset.id);
    else if (a === 'ped-compartir') compartirPedido(b.dataset.id);
    else if (a === 'ped-recibido') pedidoRecibido(b.dataset.id);
    else if (a === 'ped-borrar') borrarPedido(b.dataset.id);
  });

  document.addEventListener('input', e => {
    const t = e.target; if (!t.dataset || !t.dataset.f) return;
    if (t.dataset.f === 'iq') {
      const g = S.ingCart[+t.dataset.i], n = parseFloat(String(t.value).replace(',', '.'));
      if (g) g.q = isNaN(n) || n < 0 ? 0 : n;
      return;
    }
    if (t.dataset.f === 'cq' || t.dataset.f === 'cpu') {
      const c = cuentaSel(), x = c && c.items[+t.dataset.i], n = parseFloat(String(t.value).replace(',', '.'));
      if (!x) return;
      if (t.dataset.f === 'cq') x.q = isNaN(n) || n < 0 ? 0 : n;
      else { x.pu = isNaN(n) || n < 0 ? 0 : n; x.manual = true; t.classList.toggle('falta', !(x.pu > 0)); }
      const sub = $('#csub-' + t.dataset.i); if (sub) sub.textContent = fm(x.q * x.pu);
      $('#ctaTotal').textContent = fm(totalCuenta(c));
      actualizarSaldoCta(c);
      cambioCuenta();
      return;
    }
    const x = S.cart[+t.dataset.i]; if (!x) return;
    const v = parseFloat(String(t.value).replace(',', '.'));
    if (t.dataset.f === 'q') x.q = isNaN(v) || v < 0 ? 0 : v;
    else { x.pu = isNaN(v) || v < 0 ? 0 : v; x.manual = true; t.classList.toggle('falta', !(x.pu > 0)); }
    const sub = $('#sub-' + t.dataset.i); if (sub) sub.textContent = fm(x.q * x.pu);
    actualizarTotal();
  });

  window.addEventListener('online', renderEstado);
  window.addEventListener('offline', renderEstado);
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.instalar = e; if (S.vista === 'datos') renderDatos(); });
}

/* ================= actualizacion automatica de la app ================= */
// Al volver a la app (o cada 10 min, con internet) compara la version publicada con la instalada.
// Si hay una nueva y no hay nada a medias, se recarga sola; si hay una venta o ingreso a medias, avisa con un boton.
let ultimoChequeo = 0;
function avisoActualizar(v) {
  if ($('#avisoVersion')) return;
  const d = document.createElement('div'); d.id = 'avisoVersion';
  d.innerHTML = '<span>Hay una versión nueva de la app</span><button type="button" class="btn primary">Actualizar</button>';
  d.querySelector('button').onclick = () => { try { sessionStorage.setItem('rk-recarga', v); } catch { /* sin storage */ } location.reload(); };
  document.body.appendChild(d);
}
async function buscarActualizacion(forzar) {
  if (!navigator.onLine || !location.protocol.startsWith('http')) return;
  if (!forzar && Date.now() - ultimoChequeo < 60000) return;
  ultimoChequeo = Date.now();
  try {
    const r = await fetch('sw.js?chk=1', { cache: 'no-store' });
    if (!r.ok) return;
    const m = (await r.text()).match(/rk-ventas-v(\d+)/);
    if (!m || !(Number(m[1]) > Number(VERSION_APP))) return;
    try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); } catch { /* sin service worker */ }
    const libre = !S.cart.length && !S.ingCart.length && $('#modal').hidden && $('#camara').hidden;
    let probado = null; try { probado = sessionStorage.getItem('rk-recarga'); } catch { /* sin storage */ }
    if (libre && probado !== m[1]) { try { sessionStorage.setItem('rk-recarga', m[1]); } catch { /* sin storage */ } location.reload(); }
    else avisoActualizar(m[1]);
  } catch { /* sin conexion o sitio no disponible: se reintenta mas tarde */ }
}

/* ================= inicio ================= */
async function init() {
  try { await DB.open(); } catch { document.body.innerHTML = '<p style="padding:20px">Este navegador no permite guardar datos locales (IndexedDB).</p>'; return; }
  const [productos, clientes, ventas, cfg, meta, pin, intentos, pinV, ingresos, proveedores, bajas, imagenes, cuentas, gastos, huella, faltantes, pedidos] = await Promise.all(
    ['productos', 'clientes', 'ventas', 'cfg', 'meta', 'pin', 'pinIntentos', 'pinV', 'ingresos', 'proveedores', 'bajas', 'imagenes', 'cuentas', 'gastos', 'huella', 'faltantes', 'pedidos'].map(k => DB.get(k)));
  if (imagenes) S.imagenes = imagenes;
  if (gastos) S.gastos = gastos;
  if (faltantes) S.faltantes = faltantes;
  if (pedidos) S.pedidos = pedidos;
  if (migrarGastos()) guardar('gastos');
  if (cuentas) S.cuentas = cuentas;
  if (ingresos) S.ingresos = ingresos;
  if (bajas) S.bajas = bajas;
  if (proveedores) S.proveedores = proveedores;
  if (productos) S.productos = productos;
  if (clientes) S.clientes = clientes;
  if (ventas) S.ventas = ventas;
  if (meta) S.meta = meta;
  if (cfg) Object.assign(S.cfg, cfg);
  if (S.cfg.mediosPago.join() === 'EFECTIVO,TRANSFERENCIA') { S.cfg.mediosPago = [...MEDIOS_PAGO]; guardar('cfg'); }   // lista anterior de 2 medios
  if (pin) S.pin = pin;
  if (pin && pinV) S.pinV = pinV;
  if (pin && huella) S.huella = huella;
  if (intentos) S.intentos = intentos;
  if (S.pin) document.body.classList.add('bloqueado');
  indexar(); calcularVendidos(); migrarAnuladas();
  bind(); poblarFormulario(); mostrar('venta'); renderTodo();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  setTimeout(() => buscarActualizacion(true), 2500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) buscarActualizacion(); });
  window.addEventListener('online', () => buscarActualizacion());
  setInterval(() => buscarActualizacion(), 600000);
  if (S.pin) {
    if (hayCrypto()) await bloquear();
    else padAbrir({ titulo: 'App bloqueada', msg: 'Abrí la app desde su dirección https para poder desbloquearla.', largo: S.pin.largo, validar: async () => ({ ok: false, msg: 'Se necesita conexión segura (https).' }) });
  }
}
init();
