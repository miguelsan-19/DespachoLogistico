// Los campos del API mantienen los nombres históricos: destino = recogida, origen = entrega.
AMO.direcciones = function (mapa, iconos, alCambiar) {
    const clave = 'nam:direcciones:' + AMO.state.usuario.clienteId;
    const puntos = ['Recogida', 'Entrega'].map((nombre, i) => ({
        nombre,
        campo: document.getElementById(i ? 'envioOrigen' : 'envioDestino'),
        radio: document.getElementById(i ? 'targetOrigen' : 'targetDestino'),
        estado: document.getElementById('estado' + nombre),
        opciones: document.getElementById('opciones' + nombre),
        icono: iconos[i]
    }));
    const par = /^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/;
    const formato = ({ lat, lng }) => lat.toFixed(6) + ', ' + lng.toFixed(6);
    const valido = c => c && Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180;

    function interpretar(texto) {
        const sufijo = texto.match(/\(([^()]*)\)\s*$/);
        const m = (sufijo ? sufijo[1].trim() : texto).match(par);
        if (!m) return null;
        return { lat: Number(m[1]), lng: Number(m[2]) };
    }

    function guardar() {
        const datos = puntos.map(p => ({ texto: p.campo.value, coords: p.coords }));
        try { sessionStorage.setItem(clave, JSON.stringify(datos)); } catch { /* Almacenamiento deshabilitado */ }
        document.getElementById('clientCoordsLabel').textContent = puntos.filter(p => p.coords).length + ' de 2 puntos';
        alCambiar(puntos[0].coords, puntos[1].coords);
    }

    function encuadrar() {
        const ubicaciones = puntos.filter(p => p.coords).map(p => p.coords);
        if (ubicaciones.length) mapa.fitBounds(ubicaciones, { padding: [34, 34], maxZoom: 16 });
    }

    function invalidar(p) {
        p.busqueda?.abort();
        p.busqueda = p.pendiente = null;
        p.coords = p.texto = null;
        p.marcador?.remove();
        p.marcador = null;
        p.estado.textContent = '';
        p.opciones.hidden = true;
        p.opciones.replaceChildren();
    }

    function marcar(p, { lat, lng }, manual = false) {
        if (manual) {
            p.busqueda?.abort();
            p.busqueda = p.pendiente = null;
            p.opciones.hidden = true;
            p.opciones.replaceChildren();
            p.campo.value = formato({ lat, lng });
        }
        p.coords = { lat, lng };
        p.texto = p.campo.value.trim();
        if (!p.marcador) {
            p.marcador = L.marker(p.coords, { icon: p.icono, draggable: true, title: p.nombre })
                .addTo(mapa).on('dragend', e => marcar(p, e.target.getLatLng(), true));
        } else p.marcador.setLatLng(p.coords);
        p.estado.textContent = '✓ ' + formato(p.coords);
        guardar();
        if (manual) p.pendiente = consultarDireccion(p);
    }

    function nombreLugar(a) {
        return [...new Set([a.name, a.street, a.housenumber, a.district, a.city].filter(Boolean))].join(', ');
    }

    async function consultarDireccion(p) {
        const control = new AbortController();
        p.busqueda = control;
        const { lat, lng } = p.coords;
        const reloj = setTimeout(() => control.abort(), 6000);
        p.estado.textContent = 'Buscando dirección… ' + formato(p.coords);
        try {
            const params = new URLSearchParams({ lat, lon: lng, limit: 1 });
            const res = await fetch('https://photon.komoot.io/reverse?' + params, { signal: control.signal });
            if (!res.ok) throw Error();
            const datos = await res.json();
            if (p.busqueda !== control || control.signal.aborted) return;
            const lugar = datos.features[0];
            const nombre = nombreLugar(lugar.properties);
            const [lon, latitud] = lugar.geometry.coordinates;
            if (!nombre || mapa.distance(p.coords, [latitud, lon]) > 150) throw Error();
            p.campo.value = p.texto = nombre;
            p.estado.textContent = '✓ ' + formato(p.coords);
            guardar();
        } catch {
            if (p.busqueda === control) p.estado.textContent = 'Sin dirección cercana. Se usarán las coordenadas.';
        } finally {
            clearTimeout(reloj);
            if (p.busqueda === control) p.busqueda = p.pendiente = null;
        }
    }

    async function buscar(p, texto, signal) {
        const coords = interpretar(texto);
        if (coords) {
            if (!valido(coords)) throw Error('Coordenadas fuera de rango.');
            marcar(p, coords);
            encuadrar();
            return;
        }
        if (texto.length < 3) throw Error('Escribe una dirección más completa.');
        p.estado.textContent = 'Buscando…';
        const params = new URLSearchParams({
            q: /quito/i.test(texto) ? texto : texto + ', Quito',
            lat: '-0.22', lon: '-78.51', limit: '5'
        });
        const res = await fetch('https://photon.komoot.io/api/?' + params, { signal });
        if (!res.ok) throw Error('Servicio de direcciones no disponible.');
        const datos = await res.json();
        if (signal.aborted || texto !== p.campo.value.trim()) return;
        const lugares = datos.features.map(f => {
            const [lng, lat] = f.geometry.coordinates;
            const nombre = nombreLugar(f.properties);
            return { lat, lng, nombre };
        }).filter(l => valido(l) && mapa.distance([-0.22, -78.51], l) < 80000);
        if (!lugares.length) throw Error('Sin coincidencias cerca de Quito.');
        if (lugares.length > 1) {
            lugares.forEach((l, i) => p.opciones.add(new Option(l.nombre + ' · ' + formato(l), String(i))));
            p.opciones.hidden = false;
            p.opciones.onchange = () => {
                marcar(p, lugares[p.opciones.selectedIndex]);
                encuadrar();
            };
        }
        marcar(p, lugares[0]);
        encuadrar();
    }

    function resolver(p) {
        const texto = p.campo.value.trim();
        if (!texto || (p.coords && texto === p.texto)) return p.pendiente;
        if (p.pendiente && p.consulta === texto) return p.pendiente;
        invalidar(p);
        p.consulta = texto;
        const control = new AbortController();
        p.busqueda = control;
        const reloj = setTimeout(() => control.abort(), 8500);
        p.pendiente = buscar(p, texto, control.signal).catch(err => {
            if (p.busqueda !== control) return;
            p.estado.textContent = (err.name === 'Error' ? err.message : 'No se pudo buscar.') + ' Marca el punto en el mapa.';
        }).finally(() => {
            clearTimeout(reloj);
            if (p.busqueda === control) p.pendiente = p.busqueda = null;
        });
        return p.pendiente;
    }

    for (const p of puntos) {
        p.campo.onfocus = () => { p.radio.checked = true; };
        p.campo.oninput = () => {
            invalidar(p);
            if (valido(interpretar(p.campo.value.trim()))) resolver(p);
            else guardar();
        };
        p.campo.onchange = () => resolver(p);
        p.campo.onkeydown = e => {
            if (e.key === 'Enter') { e.preventDefault(); resolver(p); }
        };
    }
    mapa.on('click', e => marcar(puntos.find(p => p.radio.checked) || puntos[0], e.latlng, true));
    document.getElementById('limpiarDirecciones').onclick = () => {
        for (const p of puntos) { invalidar(p); p.campo.value = ''; }
        puntos[0].radio.checked = true;
        guardar();
    };

    function restaurar() {
        let datos;
        try { datos = JSON.parse(sessionStorage.getItem(clave)); } catch { /* Usar último envío */ }
        if (!datos) {
            const ultimo = Object.values(AMO.state.envios)
                .filter(e => e.clienteId === AMO.state.usuario.clienteId && e.pedidoCoords && e.origenCoords)
                .sort((a,b) => b.creadoEn - a.creadoEn)[0];
            if (!ultimo) return;
            datos = [{ texto: ultimo.destino, coords: ultimo.pedidoCoords }, { texto: ultimo.origen, coords: ultimo.origenCoords }];
        }
        puntos.forEach((p, i) => {
            p.campo.value = datos[i]?.texto || '';
            if (valido(datos[i]?.coords)) marcar(p, datos[i].coords);
        });
        encuadrar();
    }

    return {
        restaurar,
        async verificar() {
            await Promise.all(puntos.map(resolver));
            const falta = puntos.find(p => !p.coords || p.texto !== p.campo.value.trim());
            if (falta) {
                falta.radio.checked = true;
                throw Error('Verifica el punto de ' + falta.nombre.toLowerCase() + ' o márcalo en el mapa.');
            }
        }
    };
};
