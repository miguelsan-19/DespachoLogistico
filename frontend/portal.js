// =====================================================================
// AMO - portal.js
// Portal del cliente (nuevo envío + rastreo) y portal del chofer
// (mi jornada + reportar novedades). (Parte: Naomi)
// =====================================================================
(function () {
    const esCliente = () => AMO.state.usuario && AMO.state.usuario.rol === 'cliente';
    const esChofer = () => AMO.state.usuario && AMO.state.usuario.rol === 'chofer';

    // =================================================================
    // PORTAL CLIENTE
    // =================================================================
    let clientMap = null, direcciones, restaurado = false;
    let clientVehicleMarkers = {}, clientRouteLayers = {};
    let originCoords = null, destCoords = null, selectedClientVehicleId = null, activeSelectedEnvioId = null;
    let vehicleSelectionTimer = null, vehicleSelectionSecondsLeft = 0;

    const originPinIcon = L.divIcon({
        className: '', html: `<div style="filter:drop-shadow(0 3px 5px rgba(0,0,0,.4))"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 46" width="32" height="40"><path d="M18 0C8.06 0 0 8.06 0 18c0 13.5 18 28 18 28s18-14.5 18-28c0-9.94-8.06-18-18-18z" fill="#16a34a" stroke="#fff" stroke-width="2"/><circle cx="18" cy="17" r="10" fill="#fff"/></svg></div>`,
        iconSize: [32, 40], iconAnchor: [16, 40]
    });
    const pedidoPinIcon = L.divIcon({
        className: '', html: `<div style="filter:drop-shadow(0 3px 5px rgba(0,0,0,.4))"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 46" width="32" height="40"><path d="M18 0C8.06 0 0 8.06 0 18c0 13.5 18 28 18 28s18-14.5 18-28c0-9.94-8.06-18-18-18z" fill="#2563eb" stroke="#fff" stroke-width="2"/><circle cx="18" cy="17" r="10" fill="#fff"/></svg></div>`,
        iconSize: [32, 40], iconAnchor: [16, 40]
    });

    function distanciaKm(lat1, lon1, lat2, lon2) {
        const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
        return Number((R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1));
    }

    function choferDe(vehicleId) { return Object.values(AMO.state.choferes).find(ch => ch.vehicleId === vehicleId); }

    function iniciarClientMap() {
        if (clientMap || !document.getElementById('clientMap')) return;
        clientMap = L.map('clientMap').setView([-0.2295, -78.5243], 13);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap' }).addTo(clientMap);
        direcciones = AMO.direcciones(clientMap, [pedidoPinIcon, originPinIcon], (recogida, entrega) => {
            destCoords = recogida;
            originCoords = entrega;
            actualizarVehiculosCercanos();
        });
    }

    function actualizarVehiculosCercanos() {
        if (!clientMap) return;
        const ref = destCoords || originCoords || { lat: -0.2295, lng: -78.5243 };
        const lista = Object.values(AMO.state.vehicles).map(v => ({ ...v, distancia: distanciaKm(ref.lat, ref.lng, v.lat, v.lng) })).sort((a, b) => a.distancia - b.distancia);

        lista.forEach(v => {
            if (!clientVehicleMarkers[v.vehicleId]) {
                clientVehicleMarkers[v.vehicleId] = L.marker([v.lat, v.lng], { icon: AMO.iconoVehiculo(v.vehicleId) }).addTo(clientMap)
                    .on('click', () => { if (choferDe(v.vehicleId)) alternarSeleccion(v.vehicleId); });
            } else {
                AMO.moverMarcador(clientVehicleMarkers[v.vehicleId], v);
            }
        });
        renderVehiculosCercanosUI(lista);
    }

    function estadoDeSeleccion(v) {
        const lock = AMO.state.lockedVehicles[v.vehicleId];
        const estado = (AMO.state.vehicleStatuses[v.vehicleId] || {}).estado || 'disponible';
        const hasDriver = !!choferDe(v.vehicleId);
        const esBloqueoPropio = !!lock && lock.socketId === AMO.socket.id;
        const bloqueadoPorOtro = (!!lock && !esBloqueoPropio) ||
            (estado === 'reservado' && !esBloqueoPropio) ||
            estado === 'en_ruta' || estado === 'entregado';
        const esMio = selectedClientVehicleId === v.vehicleId && !bloqueadoPorOtro;
        return { hasDriver, bloqueadoPorOtro, esMio };
    }

    function renderVehiculosCercanosUI(lista) {
        const section = document.getElementById('nearbyVehiclesSection');
        const cont = document.getElementById('nearbyVehiclesList');
        // Los tooltips de Bootstrap se montan fuera del botón: un botón disabled no recibe hover.
        cont.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(el => bootstrap.Tooltip.getInstance(el)?.dispose());
        section.style.display = 'block';
        if (!lista.length) { cont.innerHTML = '<span class="text-muted small">No hay vehículos conectados.</span>'; return; }
        cont.innerHTML = lista.map(v => {
            const { hasDriver, bloqueadoPorOtro, esMio } = estadoDeSeleccion(v);
            let cls = 'amo-pick'; if (!hasDriver || bloqueadoPorOtro) cls += ' disabled'; if (bloqueadoPorOtro) cls += ' taken'; if (esMio) cls += ' selected';
            const driver = choferDe(v.vehicleId);
            const texto = !hasDriver ? 'Sin chofer' : bloqueadoPorOtro ? 'Ocupado' : `${v.vehicleId} · ${v.distancia}km`;
            const tip = !hasDriver
                ? `Unidad ${v.vehicleId} sin chofer asignado.`
                : bloqueadoPorOtro
                    ? `Unidad ${v.vehicleId} ocupada. Espera su liberación.`
                    : `${driver.nombre} · ${v.distancia} km de distancia`;
            return `<span class="amo-vehicle-tooltip" tabindex="0" data-bs-toggle="tooltip" data-bs-placement="top" title="${AMO.esc(tip)}"><button type="button" class="${cls}" data-veh="${v.vehicleId}" ${(!hasDriver || bloqueadoPorOtro) ? 'disabled aria-disabled="true"' : ''}>${AMO.esc(texto)}</button></span>`;
        }).join('');
        cont.querySelectorAll('[data-veh]').forEach(btn => btn.addEventListener('click', () => {
            const v = lista.find(x => x.vehicleId === btn.dataset.veh);
            const { hasDriver, bloqueadoPorOtro } = estadoDeSeleccion(v);
            if (!hasDriver || bloqueadoPorOtro) return;
            alternarSeleccion(v.vehicleId);
        }));
        // Reinicia los tooltips de Bootstrap tras cada repintado.
        cont.querySelectorAll('[data-bs-toggle="tooltip"]').forEach(el => {
            const previo = bootstrap.Tooltip.getInstance(el);
            if (previo) previo.dispose();
            new bootstrap.Tooltip(el);
        });
    }

    function iniciarTemporizador(vehicleId) {
        detenerTemporizador();
        vehicleSelectionSecondsLeft = 15;
        actualizarBadgeTiempo(15);
        vehicleSelectionTimer = setInterval(() => {
            vehicleSelectionSecondsLeft--;
            if (vehicleSelectionSecondsLeft <= 0) { detenerTemporizador(); desmarcarPorTiempo(vehicleId); }
            else actualizarBadgeTiempo(vehicleSelectionSecondsLeft);
        }, 1000);
    }
    function detenerTemporizador() {
        if (vehicleSelectionTimer) clearInterval(vehicleSelectionTimer);
        vehicleSelectionTimer = null;
        document.getElementById('selectionCountdownBadge')?.classList.add('d-none');
    }
    function actualizarBadgeTiempo(s) {
        const b = document.getElementById('selectionCountdownBadge');
        if (b) { b.classList.remove('d-none'); b.textContent = `${s}s`; }
    }
    function desmarcarPorTiempo(vehicleId) {
        if (selectedClientVehicleId !== vehicleId) return;
        detenerTemporizador();
        AMO.socket.emit('vehiculo:desbloquear', { vehicleId });
        selectedClientVehicleId = null;
        // El campo oculto conserva la preferencia del borrador al vencer la reserva.
        const badge = document.getElementById('selectedVehicleBadge');
        badge.className = 'amo-badge b-slate';
        badge.textContent = `${vehicleId} preferido · sin reserva`;
        AMO.toast({ titulo: 'Reserva vencida', mensaje: `Puedes guardar con ${vehicleId} como preferido. Para despachar ahora, vuelve a seleccionarlo.`, nivel: 'advertencia' });
        actualizarVehiculosCercanos();
    }
    function actualizarBadgeSeleccion(vehicleId) {
        const b = document.getElementById('selectedVehicleBadge');
        if (!b) return;
        if (vehicleId) { b.className = 'amo-badge b-blue'; b.textContent = `Vehículo ${vehicleId} reservado`; }
        else { b.className = 'amo-badge b-slate'; b.textContent = 'Ninguno seleccionado'; }
    }

    function alternarSeleccion(vehicleId) {
        const { hasDriver, bloqueadoPorOtro } = estadoDeSeleccion({ vehicleId });
        if (!hasDriver || bloqueadoPorOtro) { AMO.toast({ titulo: 'No disponible', mensaje: `La unidad ${vehicleId} está ocupada o no tiene chofer.`, nivel: 'peligro' }); return; }
        if (selectedClientVehicleId === vehicleId) {
            detenerTemporizador();
            AMO.socket.emit('vehiculo:desbloquear', { vehicleId });
            selectedClientVehicleId = null;
            document.getElementById('envioVehiculo').value = '';
            actualizarBadgeSeleccion(null);
            actualizarVehiculosCercanos();
            return;
        }
        if (selectedClientVehicleId) { detenerTemporizador(); AMO.socket.emit('vehiculo:desbloquear', { vehicleId: selectedClientVehicleId }); }
        selectedClientVehicleId = vehicleId;
        AMO.socket.emit('vehiculo:bloquear', { vehicleId });
        iniciarTemporizador(vehicleId);
        document.getElementById('envioVehiculo').value = vehicleId;
        actualizarBadgeSeleccion(vehicleId);
        actualizarVehiculosCercanos();
    }

    function liberarSeleccion() {
        detenerTemporizador();
        if (selectedClientVehicleId) { AMO.socket.emit('vehiculo:desbloquear', { vehicleId: selectedClientVehicleId }); selectedClientVehicleId = null; }
        document.getElementById('envioVehiculo').value = '';
        actualizarBadgeSeleccion(null);
        actualizarVehiculosCercanos();
        document.getElementById('targetDestino').checked = true;
    }

    function pintarRutaDinamica(routeData, targetMap, layerMap) {
        if (!targetMap || !routeData || !routeData.waypoints) return;
        const color = AMO.colorVehiculo(routeData.vehicleId);
        if (layerMap[routeData.vehicleId]) targetMap.removeLayer(layerMap[routeData.vehicleId]);
        const group = L.layerGroup();
        L.polyline(routeData.legs, { color, weight: 4, opacity: .85, smoothFactor: 0 }).addTo(group);
        if (routeData.waypoints[1]) L.marker([routeData.waypoints[1].lat, routeData.waypoints[1].lng], { icon: pedidoPinIcon }).bindPopup('Punto de recogida').addTo(group);
        if (routeData.waypoints[2]) L.marker([routeData.waypoints[2].lat, routeData.waypoints[2].lng], { icon: originPinIcon }).bindPopup('Punto de entrega').addTo(group);
        group.addTo(targetMap);
        layerMap[routeData.vehicleId] = group;
    }

    const ESTADO_INFO = {
        hacia_pedido: { texto: '1/2 Hacia la recogida', pct: 35, clase: 'b-blue' },
        recogiendo_pedido: { texto: 'Retiro en proceso', pct: 50, clase: 'b-amber' },
        hacia_origen: { texto: 'En camino a la entrega', pct: 80, clase: 'b-blue' },
        entregando_pedido: { texto: 'Llegó a la entrega', pct: 95, clase: 'b-amber' },
        entregado: { texto: 'Entregado', pct: 100, clase: 'b-green' }
    };
    function actualizarBannerRuta(routeData) {
        const box = document.getElementById('dynamicRouteStatusBox');
        if (!routeData) { box.classList.add('d-none'); return; }
        box.classList.remove('d-none');
        const info = ESTADO_INFO[routeData.status] || { texto: 'En camino', pct: 30, clase: 'b-blue' };
        document.getElementById('dynRouteVehicleTitle').textContent = `Vehículo ${routeData.vehicleId} · Envío ${routeData.envioId || ''}`;
        document.getElementById('dynRouteStatusBadge').className = `amo-badge ${info.clase}`;
        document.getElementById('dynRouteStatusBadge').textContent = info.texto;
        const nombre = choferDe(routeData.vehicleId)?.nombre.split(' ')[0] || 'Tu chofer';
        const mensajes = {
            hacia_pedido: nombre + ' va al punto de recogida.',
            recogiendo_pedido: nombre + ' está retirando tu paquete. Te avisaremos cuando salga hacia la entrega.',
            hacia_origen: nombre + ' ya retiró tu paquete y se dirige al punto de entrega.',
            entregando_pedido: nombre + ' llegó al punto de entrega.',
            entregado: '¡Tu pedido llegó a su destino!'
        };
        document.getElementById('dynRouteStepDesc').textContent = mensajes[routeData.status] || 'Preparando tu recorrido.';
        document.getElementById('dynRouteProgressBar').style.width = `${info.pct}%`;
    }

    window.seleccionarPedido = function (envioId) {
        const envio = AMO.state.envios[envioId];
        if (!envio) return;
        activeSelectedEnvioId = envioId;
        if (['pendiente', 'sin_ruta'].includes(envio.estado)) {
            if (!envio.origenCoords || !envio.pedidoCoords) {
                AMO.toast({ titulo: 'Faltan coordenadas', mensaje: 'Agrega ambos puntos con la API antes de despachar.', nivel: 'advertencia' });
                return;
            }
            const unidad = envio.preferredVehicleId ? 'el vehículo ' + envio.preferredVehicleId : 'el primer vehículo disponible';
            if (!AMO.confirmar('¿Despachar con ' + unidad + '?')) return;
            AMO.socket.emit('envio:seleccionar', { envioId });
        }
        const rData = envio.vehicleId && AMO.state.activeDynamicRoutes[envio.vehicleId];
        if (rData?.envioId === envioId) {
            actualizarBannerRuta(rData);
            if (clientMap) { pintarRutaDinamica(rData, clientMap, clientRouteLayers); clientMap.fitBounds(L.latLngBounds(rData.legs.flat()), { padding: [25, 25] }); }
        }
        renderEnviosCliente();
    };

    async function apiEnvios(method, id, datos) {
        const res = await fetch('/api/envios' + (id ? '/' + encodeURIComponent(id) : ''), {
            method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos)
        });
        if (res.status === 204) return;
        const result = await res.json();
        if (!res.ok) throw Error(result.error);
        if (datos?.preferredVehicleId && result.preferredVehicleId !== datos.preferredVehicleId && !result.vehicleId) {
            AMO.toast({ titulo: 'Vehículo sin guardar', mensaje: 'El servidor usa una versión anterior. Reinicia el backend y usa Editar para elegir el vehículo.', nivel: 'advertencia' });
        }
        return result;
    }

    function renderEnviosCliente() {
        const cont = document.getElementById('envioListCliente');
        const mios = Object.values(AMO.state.envios).filter(e => e.clienteId === AMO.state.usuario.clienteId).sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0));
        if (!mios.length) { cont.innerHTML = '<div class="amo-empty">Aún no tienes envíos. Llena el formulario para crear el primero.</div>'; return; }
        cont.innerHTML = mios.map(e => `
            <div class="d-flex flex-column gap-1 px-3 py-3 border-bottom" style="cursor:pointer;${activeSelectedEnvioId === e.id ? 'background:#eff6ff' : ''}" data-envio="${e.id}">
                <div class="d-flex justify-content-between align-items-center"><b style="font-size:.88rem">${AMO.esc(e.descripcion)}</b><span class="amo-badge ${AMO.badgeEstado(e.estado)}">${AMO.esc(ESTADO_INFO[e.estado]?.texto || e.estado.replace(/_/g, ' '))}</span></div>
                <div class="small text-break"><span class="text-primary">Recogida</span> ${AMO.esc(e.destino)}<br><span class="text-success">Entrega</span> ${AMO.esc(e.origen)}</div>
                <div class="text-muted" style="font-size:.76rem">${e.vehicleId ? `Vehículo ${AMO.esc(e.vehicleId)}` : e.preferredVehicleId ? `Vehículo preferido: ${AMO.esc(e.preferredVehicleId)}` : 'Sin vehículo'} · ${e.id}</div>
                ${['pendiente', 'sin_ruta'].includes(e.estado) ? '<div class="d-flex gap-2"><button data-action="despachar" class="btn btn-primary btn-sm">Despachar</button><button data-action="editar" class="btn btn-outline-secondary btn-sm">Editar</button><button data-action="eliminar" class="btn btn-outline-danger btn-sm">Eliminar</button></div>' : ''}
            </div>`).join('');
        cont.querySelectorAll('[data-envio]').forEach(el => el.addEventListener('click', async event => {
            const id = el.dataset.envio;
            const action = event.target.closest('button')?.dataset.action;
            try {
                if (action === 'eliminar') {
                    if (AMO.confirmar('¿Eliminar este envío pendiente?')) await apiEnvios('DELETE', id);
                } else if (action === 'editar') {
                    AMO.modalForm({
                        titulo: 'Editar paquete',
                        valores: await apiEnvios('GET', id),
                        campos: [
                            { id: 'descripcion', label: 'Descripción', required: true },
                            { id: 'pesoKg', label: 'Peso en kg' },
                            {
                                id: 'preferredVehicleId', label: 'Vehículo preferido', type: 'select',
                                placeholder: 'Primer vehículo disponible',
                                opciones: Object.keys(AMO.state.vehicles).filter(choferDe).map(id => ({
                                    value: id, label: id + ' · ' + choferDe(id).nombre
                                }))
                            }
                        ],
                        onSubmit: datos => apiEnvios('PUT', id, datos)
                    });
                } else if (action || !['pendiente', 'sin_ruta'].includes(AMO.state.envios[id]?.estado)) {
                    seleccionarPedido(id);
                }
            } catch (err) {
                AMO.toast({ titulo: 'Envío', mensaje: err.message, nivel: 'peligro' });
            }
        }));
    }

    function renderAvisosCliente() {
        const cont = document.getElementById('avisosCliente');
        if (!cont) return;
        const items = [...AMO.state.novedades].sort((a, b) => b.timestamp - a.timestamp);
        if (!items.length) { cont.innerHTML = '<div class="amo-empty">Sin avisos por ahora.</div>'; return; }
        cont.innerHTML = items.map(n => `
            <div class="px-3 py-3 border-bottom">
                <div class="d-flex justify-content-between align-items-center mb-1"><b style="font-size:.84rem">${AMO.labelTipoNovedad(n.tipo)}</b><span class="amo-badge ${n.estado === 'resuelta' ? 'b-green' : 'b-amber'}">${n.estado.replace(/_/g, ' ')}</span></div>
                <div class="small text-muted mb-1">Envío ${AMO.esc(n.envioId || '')}: ${AMO.esc(n.descripcion)}</div>
                ${n.respuesta ? `<div class="small p-2 rounded-2" style="background:#eff6ff"><b>Centro de despacho:</b> ${AMO.esc(n.respuesta)}</div>` : ''}
                <div class="text-muted mt-1" style="font-size:.7rem">${AMO.hace(n.timestamp)}</div>
            </div>`).join('');
    }

    document.getElementById('envioForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const pendiente = e.submitter?.value === 'pendiente';
        const vehicleId = pendiente ? document.getElementById('envioVehiculo').value || null : selectedClientVehicleId;
        if (!pendiente && !vehicleId) { AMO.toast({ titulo: 'Falta seleccionar vehículo', mensaje: 'Elige un vehículo disponible antes de confirmar.', nivel: 'advertencia' }); return; }
        const form = e.target;
        if (form.dataset.enviando) return;
        try {
            form.dataset.enviando = '1';
            await direcciones.verificar();
            if (!pendiente && vehicleId !== selectedClientVehicleId) throw Error('La reserva venció. Selecciona el vehículo otra vez.');
            const creado = await apiEnvios('POST', null, {
                socketId: AMO.socket.id,
                descripcion: document.getElementById('envioDescripcion').value.trim(),
                pesoKg: document.getElementById('envioPeso').value,
                origen: document.getElementById('envioOrigen').value.trim(),
                destino: document.getElementById('envioDestino').value.trim(),
                origenCoords: originCoords,
                pedidoCoords: destCoords,
                vehicleId: pendiente ? null : vehicleId,
                preferredVehicleId: vehicleId
            });
            activeSelectedEnvioId = creado.id;
            const guardado = creado.preferredVehicleId ? `Guardado con ${creado.preferredVehicleId} como preferido. La disponibilidad se verifica al despachar.` : 'Guardado sin despachar.';
            AMO.toast({ titulo: 'Envío creado', mensaje: pendiente ? guardado : 'Calculando el recorrido por calles.', nivel: 'exito' });
            form.elements.envioDescripcion.value = '';
            form.elements.envioPeso.value = '';
            liberarSeleccion();
        } catch (err) {
            AMO.toast({ titulo: 'No se pudo crear el envío', mensaje: err.message, nivel: 'peligro' });
        } finally {
            delete form.dataset.enviando;
        }
    });

    AMO.onInitAdd((data) => {
        if (!esCliente()) return;
        iniciarClientMap();
        if (!restaurado) {
            direcciones.restaurar();
            restaurado = true;
        }
        const rutas = Object.values(AMO.state.activeDynamicRoutes);
        const activa = rutas.find(r => r.envioId === activeSelectedEnvioId) || rutas[0];
        activeSelectedEnvioId = activa?.envioId || null;
        actualizarBannerRuta(activa);
        renderEnviosCliente();
        renderAvisosCliente();
        AMO.socket.on('novedad:nueva', (n) => { AMO.state.novedades.push(n); renderAvisosCliente(); });
        AMO.socket.on('novedad:actualizada', (n) => {
            const i = AMO.state.novedades.findIndex(x => x.id === n.id);
            if (i >= 0) AMO.state.novedades[i] = n; else AMO.state.novedades.push(n);
            renderAvisosCliente();
        });
        AMO.socket.on('telemetry', (v) => { AMO.state.vehicles[v.vehicleId] = v; actualizarVehiculosCercanos(); });
        AMO.socket.on('vehiculo:ficha_eliminada', ({ id }) => {
            delete AMO.state.vehicles[id];
            clientVehicleMarkers[id]?.remove();
            delete clientVehicleMarkers[id];
            actualizarVehiculosCercanos();
        });
        AMO.socket.on('vehiculo:bloqueado', (bloqueo) => {
            AMO.state.lockedVehicles[bloqueo.vehicleId] = bloqueo;
            AMO.state.vehicleStatuses[bloqueo.vehicleId] = { estado: 'reservado', envioId: null };
            actualizarVehiculosCercanos();
        });
        AMO.socket.on('vehiculo:desbloqueado', ({ vehicleId }) => {
            delete AMO.state.lockedVehicles[vehicleId];
            actualizarVehiculosCercanos();
        });
        AMO.socket.on('vehiculo:estado', ({
            vehicleId,
            estado,
            envioId
        }) => {

            // Actualizar estado local del vehículo.
            AMO.state.vehicleStatuses[vehicleId] = {
                estado,
                envioId
            };

            // Volver a pintar la lista de vehículos.
            actualizarVehiculosCercanos();

        });
        AMO.socket.on('vehiculo:bloqueo_rechazado', (d) => {
            if (selectedClientVehicleId === d.vehicleId) {
                detenerTemporizador();
                selectedClientVehicleId = null;
                document.getElementById('envioVehiculo').value = '';
                actualizarBadgeSeleccion(null);
            }
            actualizarVehiculosCercanos();
            AMO.toast({ titulo: 'Vehículo ocupado', mensaje: d.message, nivel: 'peligro' });
        });
        AMO.socket.on('vehiculo:tiempo_agotado', d => desmarcarPorTiempo(d.vehicleId));
        const mostrarRuta = r => {
            activeSelectedEnvioId = r.envioId;
            pintarRutaDinamica(r, clientMap, clientRouteLayers);
            clientMap.fitBounds(r.legs.flat(), { padding: [30, 30], maxZoom: 17 });
            actualizarBannerRuta(r);
        };
        actualizarVehiculosCercanos();
        Object.values(AMO.state.activeDynamicRoutes).forEach(mostrarRuta);
        AMO.socket.on('ruta:dinamica', mostrarRuta);
        AMO.socket.on('envio:eliminado', renderEnviosCliente);
        AMO.socket.on('vehiculo:liberado', ({ vehicleId }) => {
            clientRouteLayers[vehicleId]?.remove();
            delete clientRouteLayers[vehicleId];
        });
        AMO.socket.on('envio:creado', (e) => { AMO.state.envios[e.id] = e; renderEnviosCliente(); });
        AMO.socket.on('envio:actualizado', (e) => {

            // Actualizar los datos del pedido.
            AMO.state.envios[e.id] = e;

            // Actualizar la lista de mis pedidos.
            renderEnviosCliente();

            if (e.estado === 'sin_ruta') AMO.toast({ titulo: 'Sin ruta disponible', mensaje: 'Pulsa Despachar para reintentar.', nivel: 'advertencia' });
            // SI EL PEDIDO TERMINÓ
            if (
                e.id === activeSelectedEnvioId &&
                ['entregado', 'cancelado'].includes(e.estado)
            ) {

                // Ocultar el banner del recorrido.
                actualizarBannerRuta(null);

                // Quitar el pedido seleccionado.
                activeSelectedEnvioId = null;

                // Eliminar la ruta dibujada en el mapa.
                if (e.vehicleId) {

                    delete AMO.state.activeDynamicRoutes[e.vehicleId];

                    if (
                        clientRouteLayers[e.vehicleId] &&
                        clientMap
                    ) {

                        clientMap.removeLayer(
                            clientRouteLayers[e.vehicleId]
                        );

                        delete clientRouteLayers[e.vehicleId];
                    }
                }

                return;
            }

            // Si el pedido continúa, actualizar su recorrido.
            if (
                e.id === activeSelectedEnvioId &&
                e.vehicleId &&
                AMO.state.activeDynamicRoutes[e.vehicleId]
            ) {

                actualizarBannerRuta(
                    AMO.state.activeDynamicRoutes[e.vehicleId]
                );
            }

        });
    });

    AMO.onVistaAdd((view) => {
        if (!esCliente() || view !== 'nuevo-envio') return;
        iniciarClientMap();
        setTimeout(() => clientMap && clientMap.invalidateSize(), 50);
        renderEnviosCliente();
    });

    // =================================================================
    // PORTAL CHOFER
    // =================================================================
    let choferMap = null, choferMarker = null, choferCapas = {}, choferRutaPintada = null;

    function iniciarMapaChofer() {
        if (choferMap || !document.getElementById('mapaChofer')) return;
        choferMap = L.map('mapaChofer').setView([-0.2295, -78.5243], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap' }).addTo(choferMap);
    }

    function pintarMapaChofer() {
        if (!choferMap) return;
        const ch = AMO.state.choferes[AMO.state.usuario.choferId];
        const v = ch?.vehicleId ? AMO.state.vehicles[ch.vehicleId] : null;
        if (v) {
            if (!choferMarker) choferMarker = L.marker([v.lat, v.lng], { icon: AMO.iconoVehiculo(ch.vehicleId) }).addTo(choferMap);
            else AMO.moverMarcador(choferMarker, v);
            choferMap.panTo([v.lat, v.lng], { animate: true });
        }
        const ruta = ch?.vehicleId ? AMO.state.activeDynamicRoutes[ch.vehicleId] : null;
        // Ruta con los puntos de recogida y de entrega; solo se redibuja cuando llega una ruta nueva.
        if (ruta && ruta.waypoints && ruta !== choferRutaPintada) {
            choferRutaPintada = ruta;
            pintarRutaDinamica(ruta, choferMap, choferCapas);
            choferMap.fitBounds(L.latLngBounds(ruta.legs.flat()), { padding: [40, 40], maxZoom: 16 });
        }
    }

    const retiro = document.getElementById('retiro');
    const formulario = document.getElementById('formRetiro');
    const archivo = document.getElementById('fotoRetiro');
    const vista = document.getElementById('vistaRetiro');
    const errorRetiro = document.getElementById('errorRetiro');
    const confirmar = formulario.querySelector('[type=submit]');
    let retiroId = null;
    let foto = null;

    function limpiarFoto() {
        if (vista.src) URL.revokeObjectURL(vista.src);
        vista.removeAttribute('src');
        vista.hidden = errorRetiro.hidden = true;
        foto = null;
    }

    function sincronizarRetiro(envio) {
        const pendiente = envio?.estado === 'recogiendo_pedido' ? envio.id : null;
        if (pendiente === retiroId) return;
        retiroId = pendiente;
        retiro.close();
        formulario.reset();
        limpiarFoto();
        if (!pendiente) return;
        document.getElementById('detalleRetiro').textContent =
            'Envío ' + envio.id + ' · ' + envio.descripcion + '\nRecogida: ' + envio.destino;
        retiro.showModal();
    }

    formulario.querySelector('[type=button]').onclick = () => retiro.close();
    archivo.onchange = async () => {
        limpiarFoto();
        const fichero = archivo.files[0];
        if (!fichero) return;
        confirmar.disabled = true;
        try {
            const imagen = await createImageBitmap(fichero);
            const escala = Math.min(1, 960 / Math.max(imagen.width, imagen.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(imagen.width * escala);
            canvas.height = Math.round(imagen.height * escala);
            canvas.getContext('2d').drawImage(imagen, 0, 0, canvas.width, canvas.height);
            imagen.close();
            const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
            if (archivo.files[0] !== fichero) return;
            if (!jpeg || jpeg.size > 800000 || Math.min(canvas.width, canvas.height) < 100) throw Error();
            foto = jpeg;
            vista.src = URL.createObjectURL(foto);
            vista.hidden = false;
        } catch {
            if (archivo.files[0] !== fichero) return;
            errorRetiro.textContent = 'No se pudo preparar la imagen. Prueba con otra foto JPG o PNG.';
            errorRetiro.hidden = false;
        } finally {
            if (archivo.files[0] === fichero) confirmar.disabled = false;
        }
    };

    formulario.onsubmit = async event => {
        event.preventDefault();
        if (!foto || !retiroId || confirmar.disabled) return;
        const envioId = retiroId;
        confirmar.disabled = archivo.disabled = true;
        confirmar.textContent = 'Guardando foto…';
        try {
            const res = await AMO.socket.timeout(15000).emitWithAck('envio:recoger', { envioId, foto });
            if (!res?.ok) throw Error(res?.error || 'No se pudo confirmar el retiro.');
            AMO.toast({ titulo: 'Retiro confirmado', mensaje: 'Continúa al punto de entrega.', nivel: 'exito' });
        } catch (err) {
            if (retiroId !== envioId) return;
            errorRetiro.textContent = err.message === 'operation has timed out'
                ? 'Sin respuesta. Revisa tu conexión e inténtalo de nuevo.' : err.message;
            errorRetiro.hidden = false;
        } finally {
            confirmar.disabled = archivo.disabled = false;
            confirmar.textContent = 'Confirmar retiro e iniciar entrega';
        }
    };

    function renderChoferInfo() {
        const el = document.getElementById('choferInfo');
        const ch = AMO.state.choferes[AMO.state.usuario.choferId];
        if (!ch) { el.textContent = 'No se encontró tu ficha de chofer.'; return; }
        const v = ch.vehicleId ? AMO.state.vehicles[ch.vehicleId] : null;
        const envioId = ch.vehicleId ? (AMO.state.vehicleStatuses[ch.vehicleId] || {}).envioId : null;
        const envio = envioId ? AMO.state.envios[envioId] : null;
        sincronizarRetiro(envio);
        let html = `<div class="d-flex align-items-center gap-2 mb-2"><div class="amo-avatar">${ch.nombre.split(' ').map(p => p[0]).slice(0, 2).join('')}</div><div><b>${AMO.esc(ch.nombre)}</b><div class="text-muted" style="font-size:.78rem">${ch.vehicleId ? AMO.esc(ch.vehicleId) : 'Sin vehículo asignado'}</div></div></div>`;
        if (v) html += `<div class="small text-muted mb-2">Velocidad actual: ${(v.speed || 0).toFixed(0)} km/h · Estado: <span class="amo-badge ${AMO.badgeEstado(v.status)}">${AMO.esc(ESTADO_INFO[envio?.estado]?.texto || (v.status || '').replace(/_/g, ' '))}</span></div>`;
        if (envio && !['entregado', 'cancelado'].includes(envio.estado)) {
            html += `<div class="p-2 rounded-3" style="background:#f8fafc"><b style="font-size:.84rem">Envío ${envio.id}</b><div class="small text-muted">${AMO.esc(envio.descripcion)}</div><div class="small text-muted mt-1">Recogida: ${AMO.esc(envio.destino)}<br>Entrega: ${AMO.esc(envio.origen)}</div>
                ${retiroId ? '<button class="btn btn-primary btn-sm w-100 mt-2" data-retiro>Registrar retiro con foto</button>' :
                    envio.estado === 'entregando_pedido' ? '<button class="btn btn-success btn-sm w-100 mt-2" data-entregar="' + AMO.esc(envio.id) + '">Marcar como entregado</button>' :
                    '<div class="small fw-semibold mt-2 text-primary">' + (envio.estado === 'hacia_origen' ?
                        'Paquete retirado. Dirígete al punto de entrega.' : 'Al llegar a la recogida, registra una foto del paquete.') + '</div>'}
            </div>`;
        } else {
            html += '<div class="amo-empty py-3">Sin envío asignado en este momento.</div>';
        }
        el.innerHTML = html;
        el.querySelector('[data-retiro]')?.addEventListener('click', () => retiro.showModal());
        const entregar = el.querySelector('[data-entregar]');
        if (entregar) entregar.onclick = async () => {
            entregar.disabled = true;
            entregar.textContent = 'Confirmando…';
            try {
                const res = await AMO.socket.timeout(10000).emitWithAck('envio:entregar', { envioId: entregar.dataset.entregar });
                if (!res?.ok) throw Error(res?.error || 'No se pudo confirmar la entrega.');
                AMO.toast({ titulo: 'Entrega confirmada', mensaje: 'El cliente fue notificado.', nivel: 'exito' });
            } catch (err) {
                entregar.disabled = false;
                entregar.textContent = 'Marcar como entregado';
                AMO.toast({ titulo: 'No se pudo confirmar', mensaje: err.message === 'operation has timed out' ? 'Sin respuesta. Inténtalo de nuevo.' : err.message, nivel: 'peligro' });
            }
        };
    }

    function renderMisNovedades() {
        const cont = document.getElementById('misNovedades');
        const mias = AMO.state.novedades.filter(n => n.choferId === AMO.state.usuario.choferId).sort((a, b) => b.timestamp - a.timestamp);
        if (!mias.length) { cont.innerHTML = '<div class="amo-empty">No has reportado novedades.</div>'; return; }
        cont.innerHTML = mias.map(n => `
            <div class="px-3 py-3 border-bottom">
                <div class="d-flex justify-content-between align-items-center mb-1"><b style="font-size:.85rem">${AMO.labelTipoNovedad(n.tipo)}</b><span class="amo-badge ${n.estado === 'resuelta' ? 'b-green' : n.estado === 'en_revision' ? 'b-amber' : 'b-red'}">${n.estado.replace(/_/g, ' ')}</span></div>
                <div class="small text-muted mb-1">${AMO.esc(n.descripcion)}</div>
                ${n.respuesta ? `<div class="small p-2 rounded-2" style="background:#eff6ff"><b>Respuesta:</b> ${AMO.esc(n.respuesta)}</div>` : ''}
                <div class="text-muted mt-1" style="font-size:.7rem">${AMO.hace(n.timestamp)}</div>
            </div>`).join('');
    }

    document.getElementById('novedadForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await AMO.call('novedad:reportar', {
                tipo: document.getElementById('novedadTipo').value,
                prioridad: document.getElementById('novedadPrioridad').value,
                descripcion: document.getElementById('novedadDescripcion').value.trim()
            });
            AMO.toast({ titulo: 'Novedad enviada', mensaje: 'El centro de despacho fue notificado.', nivel: 'exito' });
            e.target.reset();
        } catch (err) {
            AMO.toast({ titulo: 'No se pudo enviar', mensaje: err.message, nivel: 'peligro' });
        }
    });

    AMO.onInitAdd((data) => {
        if (!esChofer()) return;
        iniciarMapaChofer();
        renderChoferInfo();
        renderMisNovedades();
        pintarMapaChofer();
        AMO.socket.on('telemetry', (v) => {
            AMO.state.vehicles[v.vehicleId] = v;
            if (document.querySelector('[data-view="jornada"]').classList.contains('active')) { renderChoferInfo(); pintarMapaChofer(); }
        });
        AMO.socket.on('vehiculo:estado', ({ vehicleId }) => { if (AMO.state.choferes[AMO.state.usuario.choferId]?.vehicleId === vehicleId) renderChoferInfo(); });
        AMO.socket.on('ruta:dinamica', (r) => {
            AMO.state.activeDynamicRoutes[r.vehicleId] = r;
            if (AMO.state.choferes[AMO.state.usuario.choferId]?.vehicleId === r.vehicleId) pintarMapaChofer();
        });
        AMO.socket.on('envio:actualizado', () => renderChoferInfo());
        AMO.socket.on('vehiculo:liberado', ({ vehicleId }) => {
            if (AMO.state.choferes[AMO.state.usuario.choferId]?.vehicleId === vehicleId) {
                choferCapas[vehicleId]?.remove();
                delete choferCapas[vehicleId];
                choferRutaPintada = null;
            }
        });
        AMO.socket.on('novedad:actualizada', (n) => {
            const i = AMO.state.novedades.findIndex(x => x.id === n.id);
            if (i >= 0) AMO.state.novedades[i] = n; else AMO.state.novedades.push(n);
            renderMisNovedades();
        });
        AMO.socket.on('novedad:nueva', (n) => { AMO.state.novedades.push(n); renderMisNovedades(); });
    });

    AMO.onVistaAdd((view) => {
        if (!esChofer() || view !== 'jornada') return;
        iniciarMapaChofer();
        setTimeout(() => choferMap && choferMap.invalidateSize(), 50);
        renderChoferInfo(); renderMisNovedades(); pintarMapaChofer();
    });
})();
