// =====================================================================
// AMO - common.js
// Base compartida: sesión, socket, navegación, notificaciones, toasts,
// modal de formularios y helpers de mapa. (Parte: Alexis)
// =====================================================================
window.AMO = window.AMO || {};

AMO.state = {
    usuario: null,
    vehiculosInfo: {},
    vehicles: {},
    clientes: {},
    choferes: {},
    rutas: {},
    envios: {},
    novedades: [],
    notificaciones: [],
    lockedVehicles: {},
    vehicleStatuses: {},
    activeDynamicRoutes: {},
    usuarios: []
};

// ---------------- Formato ----------------
AMO.esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
AMO.hace = (ts) => {
    const seg = Math.floor((Date.now() - ts) / 1000);
    if (seg < 60) return 'hace instantes';
    if (seg < 3600) return `hace ${Math.floor(seg / 60)} min`;
    if (seg < 86400) return `hace ${Math.floor(seg / 3600)} h`;
    return new Date(ts).toLocaleDateString('es-EC');
};
AMO.fecha = (ts) => new Date(ts).toLocaleString('es-EC', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

const TIPOS_NOVEDAD_LABEL = { accidente: 'Accidente', falla_mecanica: 'Falla mecánica', trafico: 'Tráfico / vía cerrada', retraso: 'Retraso', paquete: 'Problema con el paquete', cliente_ausente: 'Cliente ausente', otro: 'Otro' };
const PRIORIDAD_BADGE = { baja: 'b-slate', media: 'b-blue', alta: 'b-amber', critica: 'b-red' };
AMO.labelTipoNovedad = (t) => TIPOS_NOVEDAD_LABEL[t] || t;
AMO.badgePrioridad = (p) => PRIORIDAD_BADGE[p] || 'b-slate';

// ---------------- Toasts ----------------
AMO.toast = ({ titulo, mensaje, nivel = 'info' }) => {
    const cont = document.getElementById('amoToasts');
    const el = document.createElement('div');
    el.className = `amo-toast ${nivel}`;
    el.innerHTML = `<div class="tt">${AMO.esc(titulo)}</div><div class="ms">${AMO.esc(mensaje)}</div>`;
    cont.appendChild(el);
    setTimeout(() => el.remove(), 6000);
};

// ---------------- Modal genérico de formulario ----------------
AMO.modalForm = ({ titulo, campos, valores = {}, textoOk = 'Guardar', onSubmit }) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'amo-modal-backdrop';
    // Atributos HTML de validación: required, pattern, min, max, minlength, maxlength, step.
    const reglas = c => ['pattern', 'min', 'max', 'minlength', 'maxlength', 'step']
        .filter(k => c[k] !== undefined).map(k => `${k}="${AMO.esc(c[k])}"`).join(' ') +
        (c.required ? ' required' : '') + (c.mensaje ? ` title="${AMO.esc(c.mensaje)}"` : '');
    const ayuda = c => c.ayuda ? `<div class="form-text">${AMO.esc(c.ayuda)}</div>` : '';
    const etiqueta = c => `<label class="form-label small fw-semibold">${c.label}${c.required ? ' <span class="text-danger">*</span>' : ''}</label>`;
    const camposHtml = campos.map(c => {
        const val = AMO.esc(valores[c.id] ?? '');
        if (c.type === 'select') {
            const opts = c.opciones.map(o => `<option value="${AMO.esc(o.value)}" ${String(valores[c.id]) === String(o.value) ? 'selected' : ''}>${AMO.esc(o.label)}</option>`).join('');
            return `<div class="mb-3">${etiqueta(c)}<select class="form-select" name="${c.id}" ${reglas(c)}>${c.placeholder ? `<option value="">${AMO.esc(c.placeholder)}</option>` : ''}${opts}</select><div class="invalid-feedback"></div>${ayuda(c)}</div>`;
        }
        if (c.type === 'custom') return `<div class="mb-3" data-custom="${c.id}"><label class="form-label small fw-semibold">${c.label}</label><div class="amo-pick-grid" data-pick="${c.id}"></div><input type="hidden" name="${c.id}" value="${val}"></div>`;
        return `<div class="mb-3">${etiqueta(c)}<input type="${c.type || 'text'}" class="form-control" name="${c.id}" value="${val}" placeholder="${AMO.esc(c.placeholder || '')}" ${reglas(c)}><div class="invalid-feedback"></div>${ayuda(c)}</div>`;
    }).join('');
    backdrop.innerHTML = `
        <div class="amo-modal">
            <div class="amo-modal-head"><h3>${AMO.esc(titulo)}</h3><button type="button" class="btn-close ms-auto" data-cerrar></button></div>
            <form>
                <div class="amo-modal-body">${camposHtml}<div class="alert alert-danger py-2 small d-none" data-error></div></div>
                <div class="amo-modal-foot"><button type="button" class="btn btn-light border" data-cerrar>Cancelar</button><button type="submit" class="btn btn-primary">${AMO.esc(textoOk)}</button></div>
            </form>
        </div>`;
    document.body.appendChild(backdrop);
    const cerrar = () => backdrop.remove();
    backdrop.querySelectorAll('[data-cerrar]').forEach(b => b.addEventListener('click', cerrar));
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) cerrar(); });

    campos.filter(c => c.type === 'custom').forEach(c => {
        const grid = backdrop.querySelector(`[data-pick="${c.id}"]`);
        const hidden = backdrop.querySelector(`input[name="${c.id}"]`);
        c.opciones.forEach(o => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'amo-pick' + (o.disabled ? ' disabled' : '') + (String(valores[c.id]) === String(o.value) ? ' selected' : '');
            btn.textContent = o.label;
            if (!o.disabled) btn.addEventListener('click', () => {
                grid.querySelectorAll('.amo-pick').forEach(b => b.classList.remove('selected'));
                btn.classList.add('selected');
                hidden.value = o.value;
            });
            grid.appendChild(btn);
        });
    });

    const form = backdrop.querySelector('form');
    form.noValidate = true; // mostramos nuestros propios mensajes
    // Validación del lado del cliente: reglas HTML + validador propio de cada campo.
    const validarCampo = (input) => {
        const c = campos.find(x => x.id === input.name);
        if (!c) return true;
        input.value = input.type === 'password' ? input.value : input.value.trimStart();
        let msg = '';
        const v = input.validity;
        if (v.valueMissing) msg = `${c.label} es obligatorio.`;
        else if (v.patternMismatch) msg = c.mensaje || `${c.label} no tiene el formato correcto.`;
        else if (v.tooShort || (c.minlength && input.value && input.value.trim().length < c.minlength)) msg = `${c.label}: mínimo ${c.minlength} caracteres.`;
        else if (v.tooLong || (c.maxlength && input.value.length > c.maxlength)) msg = `${c.label}: máximo ${c.maxlength} caracteres.`;
        else if (v.rangeUnderflow) msg = `${c.label}: el mínimo es ${c.min}.`;
        else if (v.rangeOverflow) msg = `${c.label}: el máximo es ${c.max}.`;
        else if (v.badInput || v.stepMismatch || v.typeMismatch) msg = `${c.label} no es válido.`;
        else if (c.validar && input.value) msg = c.validar(input.value.trim(), Object.fromEntries(new FormData(form).entries())) || '';
        input.setCustomValidity(msg);
        input.classList.toggle('is-invalid', Boolean(msg));
        const fb = input.parentElement.querySelector('.invalid-feedback');
        if (fb) fb.textContent = msg;
        return !msg;
    };
    form.querySelectorAll('input:not([type=hidden]), select').forEach(i => {
        i.addEventListener('blur', () => validarCampo(i));
        i.addEventListener('input', () => { if (i.classList.contains('is-invalid')) validarCampo(i); });
    });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const inputs = [...form.querySelectorAll('input:not([type=hidden]), select')];
        const validos = inputs.map(validarCampo);
        if (validos.includes(false)) { inputs[validos.indexOf(false)].focus(); return; }
        const fd = new FormData(form);
        const datos = Object.fromEntries([...fd.entries()].map(([k, v]) => [k, typeof v === 'string' && k !== 'password' ? v.trim() : v]));
        const btn = form.querySelector('button[type=submit]');
        btn.disabled = true;
        const errBox = form.querySelector('[data-error]');
        errBox.classList.add('d-none');
        try {
            await onSubmit(datos);
            cerrar();
        } catch (err) {
            errBox.textContent = err.message || 'Ocurrió un error.';
            errBox.classList.remove('d-none');
            btn.disabled = false;
        }
    });
};

AMO.confirmar = (mensaje) => window.confirm(mensaje);

// ---------------- Reglas de validación (iguales a backend/validacion.js) ----------------
AMO.reglas = {
    nombre: { pattern: "[A-Za-zÁÉÍÓÚÜÑáéíóúüñ' .\\-]+", minlength: 3, maxlength: 80, mensaje: 'Solo letras y espacios (3 a 80).' },
    placa: { pattern: '[A-Za-z]{3}-[0-9]{3,4}', maxlength: 8, mensaje: 'Formato ABC-1234 (3 letras, guion y 3 o 4 dígitos).' },
    telefono: { pattern: '0[0-9]{8,9}', maxlength: 10, mensaje: 'Empieza con 0: 9 dígitos (fijo) o 10 (celular).' },
    cedula: { pattern: '[0-9]{10}', maxlength: 10, mensaje: 'La cédula tiene 10 dígitos.' },
    usuario: { pattern: '[a-z0-9._@\\-]{3,60}', maxlength: 60, mensaje: 'Minúsculas, números y . _ @ - (3 a 60).' },
    contrasena: { minlength: 8, maxlength: 72, mensaje: 'Mínimo 8 caracteres, con letras y números.' }
};
AMO.validarCedula = (c) => {
    if (!/^\d{10}$/.test(c)) return 'La cédula debe tener 10 dígitos.';
    const prov = Number(c.slice(0, 2));
    if (!((prov >= 1 && prov <= 24) || prov === 30) || Number(c[2]) > 5) return 'No es una cédula ecuatoriana válida.';
    let suma = 0;
    for (let i = 0; i < 9; i++) { let d = Number(c[i]) * (i % 2 === 0 ? 2 : 1); if (d > 9) d -= 9; suma += d; }
    return (10 - (suma % 10)) % 10 === Number(c[9]) ? '' : 'Cédula inválida (dígito verificador incorrecto).';
};
AMO.validarContrasena = (p) => p.length < 8 ? 'Mínimo 8 caracteres.' :
    (!/[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(p) || !/\d/.test(p)) ? 'Debe combinar letras y números.' : '';

// ---------------- Modal genérico (no-formulario): para mostrar mapas, detalle, etc. ----------------
AMO.modalCustom = ({ titulo, render, size }) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'amo-modal-backdrop';
    backdrop.innerHTML = `
        <div class="amo-modal" style="${size === 'lg' ? 'max-width:640px' : ''}">
            <div class="amo-modal-head"><h3>${AMO.esc(titulo)}</h3><button type="button" class="btn-close ms-auto" data-cerrar></button></div>
            <div class="amo-modal-body" data-body></div>
        </div>`;
    document.body.appendChild(backdrop);
    const cerrar = () => backdrop.remove();
    backdrop.querySelectorAll('[data-cerrar]').forEach(b => b.addEventListener('click', cerrar));
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) cerrar(); });
    render(backdrop.querySelector('[data-body]'), cerrar);
    return { cerrar };
};

// ---------------- Registro de hooks (admin.js / portal.js se enganchan aquí) ----------------
AMO._initHandlers = [];
AMO._vistaHandlers = [];
AMO.onInitAdd = (fn) => AMO._initHandlers.push(fn);
AMO.onVistaAdd = (fn) => AMO._vistaHandlers.push(fn);

// ---------------- Llamada a socket con promesa ----------------
AMO.call = (evento, datos) => new Promise((resolve, reject) => {
    AMO.socket.emit(evento, datos, (res) => {
        if (res && res.ok === false) reject(new Error(res.error || 'Operación rechazada.'));
        else resolve(res);
    });
});

// ---------------- Iconos de vehículo en el mapa ----------------
const VEHICLE_COLORS = ['#2563eb', '#16a34a', '#d97706', '#9333ea', '#dc2626', '#0891b2'];
AMO.colorVehiculo = (id) => {
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = id.charCodeAt(i) + ((hash << 5) - hash);
    return VEHICLE_COLORS[Math.abs(hash) % VEHICLE_COLORS.length];
};
AMO.iconoVehiculo = (id) => L.divIcon({
    className: '',
    html: `<div style="background:${AMO.colorVehiculo(id)};color:#fff;width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:800;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35)">${AMO.esc(id.replace('V', ''))}</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15]
});
AMO.badgeEstado = (status) => {
    const map = { detenido: 'b-slate', en_movimiento: 'b-blue', hacia_pedido: 'b-blue', recogiendo_pedido: 'b-amber', hacia_origen: 'b-blue', entregando_pedido: 'b-amber', entregado: 'b-green', parada_no_programada: 'b-red', desconexion: 'b-red' };
    return map[status] || 'b-slate';
};

// ---------------- Navegación ----------------
const MENUS = {
    admin: [
        { view: 'monitoreo', label: 'Monitoreo', icon: 'bi-speedometer2' },
        { view: 'vehiculos', label: 'Vehículos', icon: 'bi-truck' },
        { view: 'choferes', label: 'Choferes', icon: 'bi-person-badge' },
        { view: 'clientes', label: 'Clientes', icon: 'bi-building' },
        { view: 'rutas', label: 'Rutas', icon: 'bi-signpost-2' },
        { view: 'envios', label: 'Envíos activos', icon: 'bi-box-seam' },
        { view: 'historial', label: 'Historial', icon: 'bi-clock-history' },
        { view: 'novedades', label: 'Novedades', icon: 'bi-megaphone', badge: 'novedades' },
        { view: 'logs', label: 'Logs', icon: 'bi-journal-text' }
    ],
    cliente: [
        { view: 'nuevo-envio', label: 'Mis envíos', icon: 'bi-box-seam' }
    ],
    chofer: [
        { view: 'jornada', label: 'Mi jornada', icon: 'bi-truck' }
    ]
};
const TITULOS = {
    monitoreo: 'Monitoreo en vivo', vehiculos: 'Vehículos', choferes: 'Choferes', clientes: 'Clientes',
    rutas: 'Rutas planificadas', envios: 'Envíos activos', historial: 'Historial de entregas', novedades: 'Novedades e incidencias', logs: 'Logs del sistema',
    'nuevo-envio': 'Solicitar un envío', jornada: 'Mi jornada'
};

function irAVista(view) {
    document.querySelectorAll('.amo-section').forEach(s => s.classList.toggle('active', s.dataset.view === view));
    document.querySelectorAll('.amo-nav-link').forEach(a => a.classList.toggle('active', a.dataset.view === view));
    document.getElementById('topTitle').textContent = TITULOS[view] || 'Despacho Logístico';
    document.getElementById('topSub').textContent = { admin: 'Panel de administración', cliente: 'Portal del cliente', chofer: 'Portal del chofer' }[AMO.state.usuario.rol] || '';
    AMO._vistaHandlers.forEach(fn => fn(view));
}

function construirMenu() {
    const nav = document.getElementById('amoNav');
    const items = MENUS[AMO.state.usuario.rol] || [];
    nav.innerHTML = items.map((it, i) => `
        <li class="nav-item">
            <a class="amo-nav-link${i === 0 ? ' active' : ''}" data-view="${it.view}">
                <i class="bi ${it.icon}"></i><span>${it.label}</span>
                ${it.badge ? `<span class="badge-count d-none" data-badge="${it.badge}">0</span>` : ''}
            </a>
        </li>`).join('');
    nav.querySelectorAll('.amo-nav-link').forEach(a => a.addEventListener('click', () => irAVista(a.dataset.view)));
    if (items.length) irAVista(items[0].view);
}

function actualizarBadge(key, count) {
    const el = document.querySelector(`[data-badge="${key}"]`);
    if (!el) return;
    el.textContent = count;
    el.classList.toggle('d-none', count === 0);
}

// ---------------- Notificaciones ----------------
const NIVEL_ICON = { info: ['bi-info-circle', '#2563eb'], exito: ['bi-check2', '#16a34a'], advertencia: ['bi-exclamation-triangle', '#d97706'], peligro: ['bi-exclamation-octagon', '#dc2626'] };
function renderNotificaciones() {
    const list = document.getElementById('notifList');
    const items = [...AMO.state.notificaciones].sort((a, b) => b.timestamp - a.timestamp);
    const noLeidas = items.filter(n => !n.leida).length;
    const badge = document.getElementById('notifBadge');
    badge.textContent = noLeidas > 9 ? '9+' : noLeidas;
    badge.classList.toggle('d-none', noLeidas === 0);
    if (!items.length) { list.innerHTML = `<div class="amo-notif-empty"><i class="bi bi-bell-slash d-block mb-2" style="font-size:1.4rem"></i>Sin notificaciones</div>`; return; }
    list.innerHTML = items.map(n => {
        const [icon, color] = NIVEL_ICON[n.nivel] || NIVEL_ICON.info;
        return `<div class="amo-notif-item${n.leida ? '' : ' unread'}" data-id="${n.id}">
            <div class="ic" style="background:${color}"><i class="bi ${icon}"></i></div>
            <div><div class="tt">${AMO.esc(n.titulo)}</div><div class="ms">${AMO.esc(n.mensaje)}</div><div class="tm">${AMO.hace(n.timestamp)}</div></div>
        </div>`;
    }).join('');
    list.querySelectorAll('.amo-notif-item').forEach(el => el.addEventListener('click', () => {
        AMO.socket.emit('notificacion:leer', { id: el.dataset.id });
        const n = AMO.state.notificaciones.find(x => x.id === el.dataset.id);
        if (n) n.leida = true;
        renderNotificaciones();
    }));
}

function iniciarAMO(usuario) {
    AMO.state.usuario = usuario;
    document.getElementById('userNombre').textContent = usuario.nombre;
    document.getElementById('userRol').textContent = { admin: 'Administrador', cliente: 'Cliente', chofer: 'Chofer' }[usuario.rol] || usuario.rol;
    document.getElementById('userAvatar').textContent = usuario.nombre.split(' ').map(p => p[0]).slice(0, 2).join('').toUpperCase();
    construirMenu();

    AMO.socket = io({ withCredentials: true });
    const connEl = document.getElementById('connEstado');
    AMO.socket.on('connect', () => { connEl.className = 'amo-conn ok'; connEl.innerHTML = '<span class="dot"></span><span>En línea</span>'; });
    AMO.socket.on('disconnect', () => { connEl.className = 'amo-conn bad'; connEl.innerHTML = '<span class="dot"></span><span>Desconectado</span>'; });
    AMO.socket.on('connect_error', () => { connEl.className = 'amo-conn bad'; connEl.innerHTML = '<span class="dot"></span><span>Sin conexión</span>'; });
    AMO.socket.on('operacion:rechazada', (d) => AMO.toast({ titulo: 'Acción no permitida', mensaje: d.message, nivel: 'peligro' }));

    AMO.socket.on('disconnect', reason => {
        if (reason === 'io server disconnect') window.location.replace('/login.html');
    });
    AMO.socket.on('envio:creado', e => { AMO.state.envios[e.id] = e; });
    AMO.socket.on('envio:actualizado', e => {
        AMO.state.envios[e.id] = e;
        const ruta = AMO.state.activeDynamicRoutes[e.vehicleId];
        if (ruta?.envioId === e.id) ruta.status = e.estado;
    });
    AMO.socket.on('envio:eliminado', e => { delete AMO.state.envios[e.id]; });
    AMO.socket.on('ruta:dinamica', r => { AMO.state.activeDynamicRoutes[r.vehicleId] = r; });
    AMO.socket.on('vehiculo:estado', v => { AMO.state.vehicleStatuses[v.vehicleId] = v; });
    AMO.socket.on('vehiculo:liberado', v => { delete AMO.state.activeDynamicRoutes[v.vehicleId]; });
    AMO.socket.on('chofer:creado', c => { AMO.state.choferes[c.id] = c; });
    AMO.socket.on('chofer:actualizado', c => { AMO.state.choferes[c.id] = c; });
    AMO.socket.on('chofer:eliminado', c => { delete AMO.state.choferes[c.id]; });
    AMO.socket.on('init', (data) => {
        Object.assign(AMO.state, data);
        AMO.state.novedades = data.novedades || [];
        AMO.state.notificaciones = data.notificaciones || [];
        renderNotificaciones();
        actualizarBadge('novedades', AMO.state.novedades.filter(n => n.estado === 'abierta').length);
        AMO._initHandlers.forEach(fn => fn(data));
        const vistaActiva = document.querySelector('.amo-nav-link.active')?.dataset.view;
        if (vistaActiva) AMO._vistaHandlers.forEach(fn => fn(vistaActiva));
    });

    AMO.socket.on('notificacion', (n) => {
        AMO.state.notificaciones.push(n);
        renderNotificaciones();
        AMO.toast({ titulo: n.titulo, mensaje: n.mensaje, nivel: n.nivel });
        if (n.nivel === 'peligro' || n.nivel === 'advertencia') {
            try { new AudioContext(); } catch (e) { /* no-op */ }
        }
    });

    document.getElementById('btnNotif').addEventListener('click', () => {
        document.getElementById('notifPanel').classList.toggle('open');
    });
    document.addEventListener('click', (e) => {
        const panel = document.getElementById('notifPanel');
        if (!panel.contains(e.target) && e.target.id !== 'btnNotif' && !document.getElementById('btnNotif').contains(e.target)) panel.classList.remove('open');
    });
    document.getElementById('btnMarcarTodas').addEventListener('click', (e) => {
        e.preventDefault();
        AMO.socket.emit('notificaciones:leer_todas');
        AMO.state.notificaciones.forEach(n => n.leida = true);
        renderNotificaciones();
    });

    document.getElementById('cerrarSesion').addEventListener('click', async () => {
        try {
            const respuesta = await fetch('/api/logout', { method: 'POST' });
            if (!respuesta.ok) throw new Error('No se pudo cerrar la sesión.');
            AMO.socket.disconnect();
            window.location.replace('/login.html');
        } catch (error) {
            console.error('Error al cerrar sesión:', error);
            AMO.toast({ titulo: 'Error', mensaje: error.message, nivel: 'peligro' });
        }
    });
}
(async function arrancar() {
    try {
        const res = await fetch('/api/me');

        if (res.status === 401) {
            window.location.href = '/login.html';
            return;
        }

        if (!res.ok) {
            throw new Error(`Error al verificar sesión: ${res.status}`);
        }

        const { usuario } = await res.json();

        console.log('Usuario autenticado:', usuario.username, usuario.rol);

        iniciarAMO(usuario);

    } catch (e) {
        console.error('Error al iniciar dashboard:', e);
    }
})();

AMO.moverMarcador = function (marker, v) {
    const target = [v.lat, v.lng];
    const prev = marker.sample;
    if (prev?.lastUpdate === v.lastUpdate && prev?.envioId === v.envioId) return;
    marker.sample = v;
    cancelAnimationFrame(marker.animationFrame);
    function move(point) {
        marker.setLatLng(point);

    }

    const route = AMO.state.activeDynamicRoutes[v.vehicleId];
    const points = route?.legs?.[v.leg];
    if (!points || route.envioId !== v.envioId || prev?.envioId !== v.envioId ||
        prev.leg !== v.leg || !(v.cursor > prev.cursor)) {
        move(target);
        return;
    }

    // Incluir cada esquina entre las dos muestras UDP.
    const path = [[prev.lat, prev.lng],
        ...points.slice(Math.floor(prev.cursor) + 1, Math.ceil(v.cursor)), target];
    const lengths = [0];
    for (let i = 1; i < path.length; i++) {
        lengths.push(lengths[i - 1] + L.latLng(path[i - 1]).distanceTo(path[i]));
    }
    const start = performance.now();
    let i = 1;
    function animate(now) {
        const distance = lengths.at(-1) * Math.max(0, now - start) / 1950;
        while (i < path.length && lengths[i] <= distance) i++;
        if (i === path.length) return move(target);
        const t = (distance - lengths[i - 1]) / (lengths[i] - lengths[i - 1]);
        move(path[i - 1].map((x, axis) => x + t * (path[i][axis] - x)));
        marker.animationFrame = requestAnimationFrame(animate);
    }
    marker.animationFrame = requestAnimationFrame(animate);
};
