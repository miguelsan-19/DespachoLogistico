// Vehículos: estado, reservas y liberación.
const { vehicles, vehiculosInfo, choferes, envios, lockedVehicles, lockTimeouts, activeDynamicRoutes, vehicleAssignments, vehicleStatuses } = require('./estado');
const { io } = require('./servidor');
const { udpServer, SIMULATOR_UDP_PORT, SIMULATOR_HOST } = require('./udp');

function cargarVehiculo({ id, ...datos }) {
    vehiculosInfo[id] = { id, ...datos };
    vehicles[id] = { vehicleId: id, lat: datos.baseLat, lng: datos.baseLng, speed: 0, status: 'detenido', lastUpdate: Date.now() };
}

function continuarEntrega(vehicleId, envioId) {
    const comando = Buffer.from(JSON.stringify({ type: 'pickup_confirmed', vehicleId, envioId }));
    udpServer.send(comando, SIMULATOR_UDP_PORT, SIMULATOR_HOST);
}

// Única forma de liberar un vehículo asignado: quita la asignación y la ruta,
// avisa al simulador por UDP y a los paneles por Socket.io.
function liberarVehiculo(vehicleId) {
    const envioId = vehicleAssignments[vehicleId];
    if (!envioId) return false;
    delete vehicleAssignments[vehicleId];
    delete activeDynamicRoutes[vehicleId];
    udpServer.send(Buffer.from(JSON.stringify({ type: 'cancel_route', vehicleId })), SIMULATOR_UDP_PORT, SIMULATOR_HOST);
    actualizarEstadoVehiculo(vehicleId);
    io.emit('vehiculo:liberado', { vehicleId, envioId });
    return true;
}

function quitarBloqueo(vehicleId) {
    if (!lockedVehicles[vehicleId]) return false;
    clearTimeout(lockTimeouts[vehicleId]);
    delete lockTimeouts[vehicleId];
    delete lockedVehicles[vehicleId];
    io.emit('vehiculo:desbloqueado', { vehicleId });
    actualizarEstadoVehiculo(vehicleId);
    return true;
}

// Liberación antes de calcular la ruta (fallo al crear o al calcular la ruta).
function liberar(vehicleId, envioId) {
    if (vehicleAssignments[vehicleId] !== envioId) return;
    delete vehicleAssignments[vehicleId];
    delete activeDynamicRoutes[vehicleId];
    actualizarEstadoVehiculo(vehicleId);
    io.emit('vehiculo:liberado', { vehicleId, envioId });
}

function reservar(vehicleId, envioId, usuario, socketId) {
    const lock = lockedVehicles[vehicleId];
    if (!lock || lock.socketId !== socketId || io.sockets.sockets.get(socketId)?.data.usuario.id !== usuario.id ||
        vehicleAssignments[vehicleId] || !Object.values(choferes).some(c => c.vehicleId === vehicleId)) {
        throw Object.assign(Error('Selecciona un vehículo disponible antes de confirmar.'), { status: 409 });
    }
    vehicleAssignments[vehicleId] = envioId;
    clearTimeout(lockTimeouts[vehicleId]);
    delete lockTimeouts[vehicleId];
    delete lockedVehicles[vehicleId];
    io.emit('vehiculo:desbloqueado', { vehicleId });
    actualizarEstadoVehiculo(vehicleId);
}

function tieneChofer(id) {
    return Object.hasOwn(vehicles, id) && Object.values(choferes).some(c => c.vehicleId === id);
}

function obtenerEstadoVehiculo(vehicleId) {
    const envioId = vehicleAssignments[vehicleId];
    if (envioId) {
        const envio = envios[envioId];
        if (envio && envio.estado === 'entregado') return { estado: 'entregado', envioId };
        return { estado: 'en_ruta', envioId };
    }
    if (lockedVehicles[vehicleId]) return { estado: 'reservado', envioId: null };
    return { estado: 'disponible', envioId: null };
}

function actualizarEstadoVehiculo(vehicleId) {
    vehicleStatuses[vehicleId] = obtenerEstadoVehiculo(vehicleId);
    io.emit('vehiculo:estado', { vehicleId, ...vehicleStatuses[vehicleId] });
}

function vehiculoEstaOcupado(vehicleId) {
    return Boolean(vehicleAssignments[vehicleId] || lockedVehicles[vehicleId]);
}

module.exports = {
    cargarVehiculo, continuarEntrega, liberarVehiculo, quitarBloqueo, liberar, reservar, tieneChofer,
    obtenerEstadoVehiculo, actualizarEstadoVehiculo, vehiculoEstaOcupado
};
