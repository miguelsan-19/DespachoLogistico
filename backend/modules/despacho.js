// Envíos: publicación de cambios y cálculo de la ruta.
const logger = require('../logger');
const Envio = require('../models/Envio');
const { streetRoute, routeCommand } = require('../routing');
const { vehicles, choferes, envios, lockedVehicles, activeDynamicRoutes, vehicleAssignments } = require('./estado');
const { io } = require('./servidor');
const { udpServer, SIMULATOR_UDP_PORT, SIMULATOR_HOST } = require('./udp');
const { liberar, actualizarEstadoVehiculo } = require('./flota');
const { notificar } = require('./notificaciones');

function publicar(evento, envio, datos = envio) {
    let canal = io.to('rol:admin').to('cliente:' + envio.clienteId);
    const chofer = envio.vehicleId && Object.values(choferes).find(c => c.vehicleId === envio.vehicleId);
    if (chofer) canal = canal.to('chofer:' + chofer.id);
    canal.emit(evento, datos);
}

function actualizarEnvio(envio) {
    Envio.updateOne({ id: envio.id }, { $set: { estado: envio.estado, vehicleId: envio.vehicleId } })
        .catch(err => logger.error(`No se guardó el estado: ${err.message}`));
    publicar('envio:actualizado', envio);
}

async function iniciarRutaDinamica(envioId, vehicleId) {
    const envio = envios[envioId];
    if (!envio) return;
    const vId = vehicleId || envio.vehicleId;
    if (!vId || !['pendiente', 'sin_ruta'].includes(envio.estado)) return;
    if (!envio.pedidoCoords || !envio.origenCoords || lockedVehicles[vId] ||
        (vehicleAssignments[vId] && vehicleAssignments[vId] !== envioId)) return;
    vehicleAssignments[vId] = envioId;
    envio.vehicleId = vId;
    envio.estado = 'calculando';
    actualizarEstadoVehiculo(vId);
    actualizarEnvio(envio);

    const currentPos = vehicles[vId] || { lat: -0.2295, lng: -78.5243 };
    const pedidoCoords = envio.pedidoCoords || { lat: -0.1950, lng: -78.4850 };
    const origenCoords = envio.origenCoords || { lat: currentPos.lat, lng: currentPos.lng };

    const waypoints = [
        { lat: Number(currentPos.lat), lng: Number(currentPos.lng), label: 'vehiculo' },
        { lat: Number(pedidoCoords.lat), lng: Number(pedidoCoords.lng), label: 'pedido' },
        { lat: Number(origenCoords.lat), lng: Number(origenCoords.lng), label: 'origen' }
    ];

    let messageBuffer;
    try {
        const legs = await streetRoute(waypoints);
        messageBuffer = routeCommand(vId, envioId, legs);
        if (vehicleAssignments[vId] !== envioId) return;
        await Envio.updateOne({ id: envioId }, { $set: { legs, waypoints, estado: 'hacia_pedido', vehicleId: vId } });
        Object.assign(envio, { legs, waypoints, estado: 'hacia_pedido' });
        activeDynamicRoutes[vId] = { vehicleId: vId, envioId, waypoints, legs, status: envio.estado };
    } catch (err) {
        logger.warn(`[Ruta] ${err.message}`);
        envio.estado = 'sin_ruta';
        envio.vehicleId = null;
        liberar(vId, envioId);
        actualizarEnvio(envio);
        return;
    }
    udpServer.send(messageBuffer, SIMULATOR_UDP_PORT, SIMULATOR_HOST, (err) => {
        if (err) logger.error(`[UDP out -> Simulador] Error al enviar comando de ruta para ${vId}: ${err.message}`);
        else logger.info(`[UDP out -> Simulador] Comando de ruta dinámica enviado para ${vId} (Envío ${envioId})`);
    });

    publicar('ruta:dinamica', envio, activeDynamicRoutes[vId]);
    publicar('envio:actualizado', envio);

    const chofer = Object.values(choferes).find(c => c.vehicleId === vId);
    if (chofer) {

            await notificar({
                para: `chofer:${chofer.id}`,
                tipo: 'envio',
                nivel: 'info',
                titulo: 'Nuevo envío asignado',
                mensaje: `Se te asignó el envío ${envioId}. Revisa la ruta en tu mapa.`,
                data: { envioId }
            });
    }
}

module.exports = { publicar, actualizarEnvio, iniciarRutaDinamica };
