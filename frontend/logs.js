// =====================================================================
// AMO - logs.js
// Dashboard de logs del administrador: resumen por nivel, actividad por
// hora, servicios y tabla filtrable que se actualiza en vivo por Socket.io.
// =====================================================================
(function () {
    const COLORES = { ERROR: '#dc2626', WARN: '#d97706', INFO: '#2563eb', HTTP: '#94a3b8' };
    const MAX_FILAS = 300;
    const filtros = { dia: '', nivel: '', servicio: '', q: '' };
    let datos = null, pausado = false, enEspera = [], iniciado = false, temporizador;

    const $ = id => document.getElementById(id);
    const esAdmin = () => AMO.state.usuario?.rol === 'admin';
    const hora = ts => new Date(ts).toLocaleTimeString('es-EC', { timeZone: 'America/Guayaquil', hour12: false });
    const esHoy = () => datos && datos.dia === datos.dias[0];

    async function cargar() {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(filtros)) if (v) params.set(k, v);
        try {
            const res = await fetch('/api/logs?' + params);
            const json = await res.json();
            if (!res.ok) throw Error(json.error || 'No se pudieron cargar los logs.');
            datos = json;
            enEspera = [];
            render();
        } catch (err) {
            $('tablaLogs').innerHTML = `<tr><td colspan="4" class="amo-empty">${AMO.esc(err.message)}</td></tr>`;
        }
    }

    function render() {
        renderKpis(); renderGrafico(); renderServicios(); renderSelects(); renderTabla();
        $('logDiaLabel').textContent = datos.dia ? `${datos.dia} · ${datos.total.toLocaleString('es')} registros` : 'Sin registros';
        actualizarVivo();
    }

    function renderKpis() {
        for (const n of ['ERROR', 'WARN', 'INFO', 'HTTP']) $('logKpi' + n).textContent = (datos.niveles[n] || 0).toLocaleString('es');
        document.querySelectorAll('.log-kpi').forEach(k => k.classList.toggle('sel', k.dataset.nivel === filtros.nivel));
    }

    function renderGrafico() {
        const max = Math.max(1, ...datos.porHora.map(h => h.ERROR + h.WARN + h.INFO + h.HTTP));
        $('logChart').innerHTML = datos.porHora.map(h => {
            const total = h.ERROR + h.WARN + h.INFO + h.HTTP;
            const segs = ['ERROR', 'WARN', 'INFO', 'HTTP'].filter(n => h[n])
                .map(n => `<div class="seg" style="height:${h[n] / max * 172}px;background:${COLORES[n]}"></div>`).join('');
            const tip = total ? `${String(h.hora).padStart(2, '0')}:00 · ${total} (${h.ERROR} err, ${h.WARN} warn)` : `${String(h.hora).padStart(2, '0')}:00 · sin actividad`;
            return `<div class="log-col"><span class="barra-tot">${tip}</span>${segs}<div class="h">${h.hora % 3 === 0 ? String(h.hora).padStart(2, '0') : ''}</div></div>`;
        }).join('');
    }

    function renderServicios() {
        // Conteo por servicio a partir de los registros visibles del día (incluye los que llegan en vivo).
        const cont = {};
        for (const s of datos.servicios) cont[s] = { total: 0, err: 0 };
        for (const r of datos.registros) {
            cont[r.servicio] ||= { total: 0, err: 0 };
            cont[r.servicio].total++;
            if (r.nivel === 'ERROR') cont[r.servicio].err++;
        }
        const max = Math.max(1, ...Object.values(cont).map(c => c.total));
        const items = Object.entries(cont).sort((a, b) => b[1].total - a[1].total);
        $('logServicios').innerHTML = items.length ? items.map(([s, c]) => `
            <div class="log-serv${filtros.servicio === s ? ' sel' : ''}" data-servicio="${AMO.esc(s)}" title="Filtrar por ${AMO.esc(s)}">
                <b>${AMO.esc(s)}</b><div class="pista"><div style="width:${c.total / max * 100}%"></div></div>
                <span class="text-end">${c.total}${c.err ? `<div class="err">${c.err} err</div>` : ''}</span>
            </div>`).join('') + '<div class="small text-muted">Según los registros mostrados.</div>'
            : '<div class="amo-empty">Sin servicios</div>';
        $('logServicios').querySelectorAll('[data-servicio]').forEach(el => el.onclick = () => {
            filtros.servicio = filtros.servicio === el.dataset.servicio ? '' : el.dataset.servicio; cargar();
        });
    }

    function renderSelects() {
        $('logDia').innerHTML = datos.dias.map((d, i) => `<option value="${d}" ${d === datos.dia ? 'selected' : ''}>${i === 0 ? 'Hoy · ' : ''}${d}</option>`).join('') || '<option>Sin logs</option>';
        const sel = $('logServicio');
        sel.innerHTML = '<option value="">Todos los servicios</option>' + datos.servicios.map(s => `<option value="${AMO.esc(s)}" ${s === filtros.servicio ? 'selected' : ''}>${AMO.esc(s)}</option>`).join('');
        document.querySelectorAll('#logNiveles button').forEach(b => b.classList.toggle('active', b.dataset.nivel === filtros.nivel));
    }

    const fila = (r, nuevo) => `<tr${nuevo ? ' class="nuevo"' : ''}><td class="text-muted">${hora(r.ts)}</td><td><span class="log-nivel ${r.nivel}">${r.nivel}</span></td><td>${AMO.esc(r.servicio)}</td><td class="msg">${AMO.esc(r.mensaje)}</td></tr>`;

    function renderTabla() {
        $('tablaLogs').innerHTML = datos.registros.length ? datos.registros.map(r => fila(r)).join('')
            : '<tr><td colspan="4" class="amo-empty">No hay registros con estos filtros</td></tr>';
        renderPie();
    }

    function renderPie() {
        const mostrados = datos.registros.length;
        $('logPie').textContent = `Mostrando ${mostrados} de ${datos.coincidencias.toLocaleString('es')} coincidencias` +
            (datos.coincidencias > mostrados ? ' (los más recientes)' : '') + (enEspera.length ? ` · ${enEspera.length} nuevos en pausa` : '');
    }

    function actualizarVivo() {
        const vivo = $('logVivo');
        const activo = esHoy() && !pausado;
        vivo.className = 'log-vivo ms-2' + (activo ? '' : ' pausa');
        vivo.innerHTML = `<span class="dot"></span>${!esHoy() ? 'Día anterior' : pausado ? 'En pausa' : 'En vivo'}`;
        $('logPausar').innerHTML = `<i class="bi bi-${pausado ? 'play' : 'pause'}-fill"></i>`;
        $('logPausar').title = pausado ? 'Reanudar el modo en vivo' : 'Pausar el modo en vivo';
    }

    const coincide = r => (!filtros.nivel || r.nivel === filtros.nivel) && (!filtros.servicio || r.servicio === filtros.servicio) &&
        (!filtros.q || r.mensaje.toLowerCase().includes(filtros.q.toLowerCase()));

    // Registros nuevos que llegan por Socket.io (de cualquier servicio).
    function recibir(nuevos) {
        if (!datos || !esHoy()) return;
        for (const r of nuevos) {
            datos.total++;
            datos.niveles[r.nivel] = (datos.niveles[r.nivel] || 0) + 1;
            const h = Number(new Date(r.ts - 5 * 3600000).toISOString().slice(11, 13));
            if (datos.porHora[h] && r.nivel in datos.porHora[h]) datos.porHora[h][r.nivel]++;
            if (!datos.servicios.includes(r.servicio)) datos.servicios.push(r.servicio);
        }
        const visibles = nuevos.filter(coincide).reverse();
        datos.coincidencias += visibles.length;
        if (pausado) enEspera.unshift(...visibles);
        else agregarFilas(visibles);
        if (document.querySelector('.amo-section[data-view="logs"].active')) { renderKpis(); renderGrafico(); renderServicios(); }
        $('logDiaLabel').textContent = `${datos.dia} · ${datos.total.toLocaleString('es')} registros`;
        renderPie();
    }

    function agregarFilas(lista) {
        if (!lista.length) return;
        datos.registros = [...lista, ...datos.registros].slice(0, MAX_FILAS);
        const tbody = $('tablaLogs');
        if (tbody.querySelector('.amo-empty')) tbody.innerHTML = '';
        tbody.insertAdjacentHTML('afterbegin', lista.map(r => fila(r, true)).join(''));
        while (tbody.rows.length > MAX_FILAS) tbody.deleteRow(-1);
    }

    function instalarEventos() {
        $('logDia').onchange = e => { filtros.dia = e.target.value; cargar(); };
        $('logServicio').onchange = e => { filtros.servicio = e.target.value; cargar(); };
        document.querySelectorAll('#logNiveles button').forEach(b => b.onclick = () => { filtros.nivel = b.dataset.nivel; cargar(); });
        document.querySelectorAll('.log-kpi').forEach(k => k.onclick = () => { filtros.nivel = filtros.nivel === k.dataset.nivel ? '' : k.dataset.nivel; cargar(); });
        $('logBuscar').oninput = e => { clearTimeout(temporizador); temporizador = setTimeout(() => { filtros.q = e.target.value.trim(); cargar(); }, 350); };
        $('logRecargar').onclick = cargar;
        $('logPausar').onclick = () => {
            pausado = !pausado;
            if (!pausado) { agregarFilas(enEspera); enEspera = []; renderPie(); }
            actualizarVivo();
        };
    }

    AMO.onInitAdd(() => {
        if (!esAdmin() || iniciado) return;
        iniciado = true;
        instalarEventos();
        AMO.socket.on('log:nuevo', recibir);
    });
    AMO.onVistaAdd(view => { if (view === 'logs' && esAdmin()) cargar(); });
})();
