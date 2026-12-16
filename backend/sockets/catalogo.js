// Administrador: vehículos, clientes, choferes y rutas planificadas.
const V = require('../validacion');
const { perfiles } = require('../models/Perfiles');
const cuentas = require('../modules/cuentas');
const { randomUUID } = require('node:crypto');
const { Vehiculo, Ruta } = require('../models/Operacion');
const { vehicles, vehiculosInfo, clientes, choferes, rutas, envios, vehicleStatuses, siguiente } = require('../modules/estado');
const { io } = require('../modules/servidor');
const { udpServer, SIMULATOR_UDP_PORT, SIMULATOR_HOST } = require('../modules/udp');
const { cargarVehiculo, obtenerEstadoVehiculo, vehiculoEstaOcupado } = require('../modules/flota');

module.exports = function ({ esRol, denegar, guardar }) {
    // =================================================================
    // ROL ADMINISTRADOR - CRUD completo
    // =================================================================

    // ---- Vehículos ----
    function validarVehiculo(data, actual = {}) {
        const v = { ...actual };
        if (!actual.id || data.placa !== undefined) v.placa = V.placa(data.placa);
        if (!actual.id || data.marca !== undefined) v.marca = V.texto(data.marca, 'La marca', { min: 2, max: 40 });
        if (!actual.id || data.modelo !== undefined) v.modelo = V.texto(data.modelo, 'El modelo', { min: 1, max: 40 });
        if (!actual.id || data.tipo !== undefined) v.tipo = V.opcion(data.tipo, 'El tipo', V.TIPOS_VEHICULO);
        if (!actual.id || data.capacidadKg !== undefined) {
            v.capacidadKg = V.numero(data.capacidadKg, 'La capacidad (kg)', { min: 50, max: 30000 });
        }
        if (!actual.id) {
            const lat = V.numero(data.baseLat, 'La latitud base', { min: -90, max: 90, opcional: true });
            const lng = V.numero(data.baseLng, 'La longitud base', { min: -180, max: 180, opcional: true });
            v.baseLat = lat ?? -0.2295;
            v.baseLng = lng ?? -78.5243;
        }
        if (Object.values(vehiculosInfo).some(x => x.id !== actual.id && x.placa === v.placa)) {
            V.invalido('Ya existe un vehículo con esa placa.');
        }
        return v;
    }

    guardar('vehiculo:crear', async (data, ack) => {
        if (!esRol('admin')) return denegar();
        const ficha = { id: `V${String(siguiente.vehiculo).padStart(3, '0')}`, ...validarVehiculo(data) };
        await Vehiculo.create(ficha);
        siguiente.vehiculo++;
        cargarVehiculo(ficha);
        vehicleStatuses[ficha.id] = obtenerEstadoVehiculo(ficha.id);
        // Avisar al simulador por UDP para que empiece a emitir telemetría de este vehículo
        const cmdAlta = Buffer.from(JSON.stringify({ type: 'add_vehicle', vehicleId: ficha.id, lat: ficha.baseLat, lng: ficha.baseLng }));
        udpServer.send(cmdAlta, SIMULATOR_UDP_PORT, SIMULATOR_HOST);
        io.emit('vehiculo:ficha_creada', vehiculosInfo[ficha.id]);
        io.emit('telemetry', vehicles[ficha.id]);
        ack?.({ ok: true, vehiculo: vehiculosInfo[ficha.id] });
    }, true);

    guardar('vehiculo:editar', async (data, ack) => {
        if (!esRol('admin')) return denegar();
        const actual = typeof data.id === 'string' && vehiculosInfo[data.id];
        if (!actual) return ack?.({ ok: false, error: 'Vehículo no encontrado.' });
        const v = validarVehiculo(data, actual);
        await Vehiculo.updateOne({ id: v.id }, { $set: v }, { runValidators: true });
        vehiculosInfo[v.id] = v;
        io.emit('vehiculo:ficha_actualizada', v);
        ack?.({ ok: true, vehiculo: v });
    }, true);

    guardar('vehiculo:eliminar', async (data, ack) => {
        if (!esRol('admin')) return denegar();
        const { id } = data || {};
        if (typeof id !== 'string' || !vehiculosInfo[id]) return ack?.({ ok: false, error: 'Vehículo no encontrado.' });
        if (Object.values(choferes).some(ch => ch.vehicleId === id)) {
            return ack?.({ ok: false, error: 'No se puede eliminar: tiene un chofer asignado. Reasígnalo primero.' });
        }
        if (vehiculoEstaOcupado(id)) {
            return ack?.({ ok: false, error: 'No se puede eliminar: el vehículo está reservado o tiene un envío activo.' });
        }
        if (Object.values(rutas).some(r => r.vehicleId === id && ['planificada', 'en_curso'].includes(r.estado))) {
            return ack?.({ ok: false, error: 'No se puede eliminar: tiene rutas planificadas o en curso.' });
        }
        await Vehiculo.deleteOne({ id });
        delete vehiculosInfo[id];
        delete vehicles[id];
        delete vehicleStatuses[id];
        const cmdBaja = Buffer.from(JSON.stringify({ type: 'remove_vehicle', vehicleId: id }));
        udpServer.send(cmdBaja, SIMULATOR_UDP_PORT, SIMULATOR_HOST);
        io.emit('vehiculo:ficha_eliminada', { id });
        ack?.({ ok: true });
    }, true);

    // Las fichas se vinculan al acceso mediante usuarioId.
    for (const rol of ['cliente', 'chofer']) {
        const esChofer = rol === 'chofer';
        const lista = esChofer ? choferes : clientes;
        for (const accion of ['crear', 'editar', 'eliminar']) {
            guardar(rol + ':' + accion, async (datos, ack) => {
                if (!esRol('admin')) return denegar();
                const fallo = error => ack?.({ ok: false, error });
                const id = accion === 'crear' ? (esChofer ? 'CH' : 'C') + randomUUID() : datos?.id;
                if (accion !== 'crear' && !Object.hasOwn(lista, id)) return fallo('Registro inexistente.');
                try {
                    if (accion === 'eliminar') {
                        if (esChofer ? vehiculoEstaOcupado(lista[id].vehicleId) :
                            Object.values(envios).some(e => e.clienteId === id && !['entregado','cancelado'].includes(e.estado))) {
                            return fallo('Hay una reserva o envío activo.');
                        }
                        const anterior = await perfiles[rol].findOneAndDelete({ usuarioId: id }).lean();
                        try {
                            await cuentas.eliminar(id, rol);
                        } catch (err) {
                            if (anterior) await perfiles[rol].create(anterior);
                            throw err;
                        }
                        delete lista[id];
                        io.in('usuario:' + id).disconnectSockets(true);
                        io.emit(rol + ':eliminado', { id });
                        return ack?.({ ok: true });
                    }
                    const ficha = { ...lista[id], id };
                    const nuevo = accion === 'crear';
                    const cambia = key => nuevo || datos[key] !== undefined;
                    if (cambia('nombre')) ficha.nombre = V.nombre(datos.nombre);
                    if (cambia('telefono')) ficha.telefono = V.telefono(datos.telefono);
                    if (!esChofer && cambia('empresa')) {
                        ficha.empresa = V.texto(datos.empresa, 'La empresa', { min: 2, max: 80, opcional: true });
                    }
                    if (esChofer) {
                        if (cambia('cedula')) ficha.cedula = V.cedula(datos.cedula, { opcional: false });
                        if (cambia('licencia')) ficha.licencia = V.opcion(datos.licencia, 'El tipo de licencia', V.LICENCIAS);
                        if (cambia('vehicleId')) {
                            if (datos.vehicleId !== undefined && datos.vehicleId !== null && typeof datos.vehicleId !== 'string') {
                                return fallo('Vehículo no válido.');
                            }
                            ficha.vehicleId = datos.vehicleId || null;
                        }
                        if (Object.values(lista).some(c => c.id !== id && c.cedula === ficha.cedula)) {
                            return fallo('Ya existe un chofer con esa cédula.');
                        }
                    }
                    // Usuario y contraseña de acceso: ambos o ninguno.
                    if (nuevo && (datos.username || datos.password)) {
                        datos.username = V.usuarioAcceso(datos.username);
                        V.contrasena(datos.password);
                    }
                    if (esChofer) {
                        ficha.vehicleId ||= null;
                        if (ficha.vehicleId && !vehiculosInfo[ficha.vehicleId]) return fallo('Vehículo no encontrado.');
                        if (ficha.vehicleId !== lista[id]?.vehicleId && vehiculoEstaOcupado(lista[id]?.vehicleId)) return fallo('Vehículo ocupado.');
                        if (ficha.vehicleId && Object.values(lista).some(c => c.id !== id && c.vehicleId === ficha.vehicleId)) {
                            return fallo('El vehículo ya tiene chofer.');
                        }
                    }
                    const { id: _, ...perfil } = ficha;
                    if (accion === 'crear') {
                        // La cuenta es del servicio de autenticación; si la ficha falla, se deshace.
                        await cuentas.crear({ _id: id, rol, nombre: ficha.nombre }, datos.username, datos.password);
                        try {
                            await perfiles[rol].create({ ...perfil, usuarioId: id });
                        } catch (err) {
                            await cuentas.eliminar(id, rol).catch(() => {});
                            throw err;
                        }
                    } else {
                        if (ficha.nombre !== lista[id].nombre) await cuentas.renombrar(id, ficha.nombre);
                        await perfiles[rol].updateOne({ usuarioId: id }, { $set: perfil }, { runValidators: true });
                    }
                    lista[id] = ficha;
                    const evento = rol + (accion === 'crear' ? ':creado' : ':actualizado');
                    io.to('rol:admin').emit(evento, ficha);
                    if (esChofer) io.to('rol:cliente').to('rol:chofer').emit(evento, { id, nombre: ficha.nombre, vehicleId: ficha.vehicleId });
                    ack?.({ ok: true, [rol]: ficha });
                } catch (err) {
                    fallo(err.code === 11000 ? 'Usuario o vehículo ya registrado.' : err.status ? err.message : 'No se pudo guardar.');
                }
            }, true);
        }
    }

    // ---- Rutas planificadas (CRUD del admin) ----
    function validarRuta(data, actual = {}) {
        const nueva = !actual.id;
        const cambia = key => nueva || data[key] !== undefined;
        const ruta = { ...actual };
        if (cambia('nombre')) ruta.nombre = V.texto(data.nombre, 'El nombre de la ruta', { min: 3, max: 60 });
        if (cambia('origen')) ruta.origen = V.texto(data.origen, 'El origen', { min: 3, max: 120 });
        if (cambia('destino')) ruta.destino = V.texto(data.destino, 'El destino', { min: 3, max: 120 });
        if (ruta.origen.toLowerCase() === ruta.destino.toLowerCase()) V.invalido('El origen y el destino deben ser distintos.');
        if (cambia('vehicleId')) {
            ruta.vehicleId = data.vehicleId || null;
            if (ruta.vehicleId && (typeof ruta.vehicleId !== 'string' || !vehiculosInfo[ruta.vehicleId])) V.invalido('Vehículo no encontrado.');
        }
        if (cambia('choferId')) {
            ruta.choferId = data.choferId || null;
            if (ruta.choferId && (typeof ruta.choferId !== 'string' || !Object.hasOwn(choferes, ruta.choferId))) V.invalido('Chofer no encontrado.');
        }
        ruta.estado = nueva ? 'planificada' : V.opcion(data.estado ?? actual.estado, 'El estado', V.ESTADOS_RUTA);
        if (Object.values(rutas).some(r => r.id !== actual.id && r.nombre.toLowerCase() === ruta.nombre.toLowerCase())) {
            V.invalido('Ya existe una ruta con ese nombre.');
        }
        return ruta;
    }

    guardar('ruta:crear', async (data, ack) => {
        if (!esRol('admin')) return denegar();
        const ruta = { id: `R${siguiente.ruta}`, ...validarRuta(data) };
        await Ruta.create(ruta);
        siguiente.ruta++;
        rutas[ruta.id] = ruta;
        io.to('rol:admin').emit('ruta:creada', ruta);
        ack?.({ ok: true, ruta });
    }, true);

    guardar('ruta:editar', async (data, ack) => {
        if (!esRol('admin')) return denegar();
        const actual = typeof data.id === 'string' && rutas[data.id];
        if (!actual) return ack?.({ ok: false, error: 'Ruta no encontrada.' });
        const ruta = validarRuta(data, actual);
        await Ruta.updateOne({ id: ruta.id }, { $set: ruta }, { runValidators: true });
        rutas[ruta.id] = ruta;
        io.to('rol:admin').emit('ruta:actualizada', ruta);
        ack?.({ ok: true, ruta });
    }, true);

    guardar('ruta:eliminar', async (data, ack) => {
        if (!esRol('admin')) return denegar();
        const ruta = typeof data.id === 'string' && rutas[data.id];
        if (!ruta) return ack?.({ ok: false, error: 'Ruta no encontrada.' });
        if (ruta.estado === 'en_curso') return ack?.({ ok: false, error: 'No se puede eliminar una ruta en curso.' });
        await Ruta.deleteOne({ id: ruta.id });
        delete rutas[ruta.id];
        io.to('rol:admin').emit('ruta:eliminada', { id: ruta.id });
        ack?.({ ok: true });
    }, true);
};
