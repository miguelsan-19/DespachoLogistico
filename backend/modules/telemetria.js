// Gateway UDP: recibe la telemetría del simulador (Lab 1).
const logger = require('../logger');
const { vehicles, vehiculosInfo, choferes, envios, activeDynamicRoutes, vehicleAssignments } = require('./estado');
const { io } = require('./servidor');
const { udpServer, SIMULATOR_UDP_PORT, SIMULATOR_HOST } = require('./udp');
const { continuarEntrega, actualizarEstadoVehiculo } = require('./flota');
const { notificar } = require('./notificaciones');
const { actualizarEnvio } = require('./despacho');

udpServer.on('message', async (msg, rinfo) => {
    let payload;
    try {
        payload = JSON.parse(msg.toString());
    } catch (err) {
        logger.warn(`[UDP] Paquete inválido de ${rinfo.address}:${rinfo.port} - no es JSON`);
        return;
    }

    if (payload?.type === 'sync_fleet') {
        const flota = Object.values(vehiculosInfo).map(({ id, baseLat, baseLng }) => [id, baseLat, baseLng]);
        const respuesta = Buffer.from(JSON.stringify({ type: 'fleet_info', flota }));
        udpServer.send(respuesta, SIMULATOR_UDP_PORT, SIMULATOR_HOST);
        return;
    }
    const { vehicleId, lat, lng, speed, timestamp, status, envioId } = payload || {};
    if (!vehicleId || typeof lat !== 'number' || typeof lng !== 'number') {
        logger.warn(`[UDP] Payload de telemetría incompleto, se descarta: ${JSON.stringify(payload).slice(0, 200)}`);
        return;
    }

    if (!Object.hasOwn(vehicles, vehicleId)) return;
    if (envioId && (vehicleAssignments[vehicleId] !== envioId || activeDynamicRoutes[vehicleId]?.envioId !== envioId)) return;
    if (envioId) {
        const estado = envios[envioId]?.estado;
        if (estado === 'entregado') return;
        if (estado === 'hacia_origen' && status === 'recogiendo_pedido') {
            // Reintentar si se perdió la confirmación UDP.
            continuarEntrega(vehicleId, envioId);
            return;
        }
        if (['hacia_origen', 'entregando_pedido'].includes(status) && !['hacia_origen', 'entregando_pedido'].includes(estado)) return;
        // Ya llegó al destino: un paquete atrasado no debe hacerlo retroceder.
        if (estado === 'entregando_pedido' && status !== 'entregando_pedido') return;
        if (status === 'hacia_pedido' && estado !== 'hacia_pedido') return;
    }
    vehicles[vehicleId] = {
        leg: payload.leg, cursor: payload.cursor,
        vehicleId,
        lat,
        lng,
        speed: speed || 0,
        status: status || 'detenido',
        envioId: envioId || null,
        lastUpdate: timestamp || Date.now()
    };

    // Sincronizar estado en tiempo real del pedido asignado
    if (envioId && envios[envioId] && ['hacia_pedido','recogiendo_pedido','hacia_origen','entregando_pedido'].includes(status)) {
        if (envios[envioId].estado !== status) {
            envios[envioId].estado = status;
            actualizarEnvio(envios[envioId]);
            if (status === 'recogiendo_pedido') {
                const chofer = Object.values(choferes).find(c => c.vehicleId === vehicleId);
                const nombre = chofer?.nombre?.trim().split(/\s+/)[0] || 'Tu chofer';
                void notificar({
                    para: 'cliente:' + envios[envioId].clienteId,
                    tipo: 'envio',
                    titulo: 'Retiro en proceso · ' + envioId,
                    mensaje: nombre + ' llegó al punto de recogida y está retirando tu paquete.',
                    data: { envioId, estado: status }
                });
            }
            if (status === 'entregando_pedido') {
                // La entrega se completa cuando el chofer la confirma (evento envio:entregar).
                const chofer = Object.values(choferes).find(c => c.vehicleId === vehicleId);
                const nombre = chofer?.nombre?.trim().split(/\s+/)[0] || 'Tu chofer';
                void notificar({
                    para: 'cliente:' + envios[envioId].clienteId,
                    tipo: 'envio',
                    titulo: 'Tu pedido llegó · ' + envioId,
                    mensaje: nombre + ' llegó al punto de entrega.',
                    data: { envioId, estado: status }
                });
            }
            // Actualizar el estado del vehículo en tiempo real
            if (vehicleAssignments[vehicleId] === envioId) {
                actualizarEstadoVehiculo(vehicleId);
            }
            logger.info(`[Estado Pedido] ${envioId} actualizado a: ${status}`);
        }
    }

    if (envioId && activeDynamicRoutes[vehicleId]) {
        activeDynamicRoutes[vehicleId].status = status;
    }

    // Reemitir por WebSockets a todos los dashboards conectados
    io.emit('telemetry', vehicles[vehicleId]);

    // Detección de anomalías
    if (status === 'parada_no_programada' || status === 'desconexion') {
        io.emit('alert', {
            vehicleId,
            type: status,
            message: `Vehículo ${vehicleId}: ${status.replace(/_/g, ' ')}`,
            timestamp: Date.now()
        });
    }
});

udpServer.on('error', (err) => {
    logger.error(`[UDP] Error en el gateway: ${err.stack}`);
});
