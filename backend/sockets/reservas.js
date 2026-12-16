// Bloqueo, reserva y liberación de vehículos.
const logger = require('../logger');
const Envio = require('../models/Envio');
const { vehiculosInfo, choferes, envios, lockedVehicles, lockTimeouts, vehicleAssignments } = require('../modules/estado');
const { io } = require('../modules/servidor');
const { liberarVehiculo, quitarBloqueo, actualizarEstadoVehiculo } = require('../modules/flota');
const { notificar } = require('../modules/notificaciones');
const { publicar } = require('../modules/despacho');

module.exports = function ({ socket, usuario, esRol, denegar, guardar }) {
    // ---------------- Bloqueo / Reserva de Vehículo (Exclusión Mutua) ----------------
    socket.on('vehiculo:bloquear', (data) => {
        if (!esRol('cliente')) return denegar();
        const { vehicleId, clienteId } = data || {};
        if (vehicleAssignments[vehicleId]) {
            socket.emit('vehiculo:bloqueo_rechazado', { vehicleId, message: `El vehículo ${vehicleId} está ocupado. Debes esperar hasta que sea liberado.` });
            return;
        }
        if (clienteId && clienteId !== usuario.clienteId) return denegar();
        if (!vehicleId) return;

        const hasDriver = Object.values(choferes).some((ch) => ch.vehicleId === vehicleId);
        if (!hasDriver) {
            socket.emit('vehiculo:bloqueo_rechazado', { vehicleId, message: `El vehículo ${vehicleId} no puede ser seleccionado porque no tiene chofer asignado.` });
            return;
        }

        const currentLock = lockedVehicles[vehicleId];
        if (currentLock && currentLock.socketId !== socket.id) {
            socket.emit('vehiculo:bloqueo_rechazado', { vehicleId, clienteId: currentLock.clienteId, message: `El vehículo ${vehicleId} ya está bloqueado por otro cliente.` });
            return;
        }

        for (const [vId, lock] of Object.entries(lockedVehicles)) {
            if (lock.socketId === socket.id && vId !== vehicleId) {
                if (lockTimeouts[vId]) { clearTimeout(lockTimeouts[vId]); delete lockTimeouts[vId]; }
                delete lockedVehicles[vId];
                io.emit('vehiculo:desbloqueado', { vehicleId: vId });
                actualizarEstadoVehiculo(vId);
            }
        }
        if (lockTimeouts[vehicleId]) { clearTimeout(lockTimeouts[vehicleId]); delete lockTimeouts[vehicleId]; }

        const LOCK_TIMEOUT_MS = 15000;
        lockedVehicles[vehicleId] = { vehicleId, clienteId: usuario.clienteId, socketId: socket.id, lockedAt: Date.now(), expiresIn: LOCK_TIMEOUT_MS };

        lockTimeouts[vehicleId] = setTimeout(() => {
            if (lockedVehicles[vehicleId] && lockedVehicles[vehicleId].socketId === socket.id) {
                logger.info(`[Temporizador 15s] Vehículo ${vehicleId} deseleccionado por no confirmar pedido a tiempo.`);
                delete lockedVehicles[vehicleId];
                delete lockTimeouts[vehicleId];
                io.emit('vehiculo:desbloqueado', { vehicleId });
                actualizarEstadoVehiculo(vehicleId);
                socket.emit('vehiculo:tiempo_agotado', { vehicleId, message: `Tiempo agotado (15 segundos): no confirmaste el pedido. El vehículo ${vehicleId} fue deseleccionado automáticamente.` });
            }
        }, LOCK_TIMEOUT_MS);

        io.emit('vehiculo:bloqueado', lockedVehicles[vehicleId]);
        actualizarEstadoVehiculo(vehicleId);
        logger.info(`[Socket.io] Vehículo ${vehicleId} bloqueado por cliente ${usuario.clienteId} (${socket.id}) - expira en 15s`);
    });

    socket.on('vehiculo:desbloquear', (data) => {
        if (!esRol('cliente')) return denegar();
        const { vehicleId } = data || {};
        if (!vehicleId) return;
        const currentLock = lockedVehicles[vehicleId];
        if (currentLock && currentLock.socketId === socket.id) {
            if (lockTimeouts[vehicleId]) { clearTimeout(lockTimeouts[vehicleId]); delete lockTimeouts[vehicleId]; }
            delete lockedVehicles[vehicleId];
            io.emit('vehiculo:desbloqueado', { vehicleId });
            actualizarEstadoVehiculo(vehicleId);
            logger.info(`[Socket.io] Vehículo ${vehicleId} desbloqueado/desmarcado por ${socket.id}`);
        }
    });

    // ---- Liberar un vehículo a la fuerza (solo admin) ----
    // Quita la reserva temporal o, si tiene un envío sin terminar, lo cancela y avisa al cliente y al chofer.
    guardar('vehiculo:forzar_liberar', async (data, ack) => {
        if (!esRol('admin')) return ack?.({ ok: false, error: 'Solo el administrador puede liberar vehículos.' });
        const vehicleId = data?.vehicleId;
        if (typeof vehicleId !== 'string' || !vehiculosInfo[vehicleId]) return ack?.({ ok: false, error: 'Vehículo no encontrado.' });
        const envioId = vehicleAssignments[vehicleId];
        if (!envioId) {
            if (quitarBloqueo(vehicleId)) {
                logger.info(`[Admin] Reserva del vehículo ${vehicleId} anulada`);
                return ack?.({ ok: true, message: 'Reserva anulada.' });
            }
            return ack?.({ ok: false, error: 'El vehículo ya está disponible.' });
        }
        const envio = envios[envioId];
        if (envio && envio.estado !== 'entregado') {
            await Envio.updateOne({ id: envioId }, { $set: { estado: 'cancelado' } });
            envio.estado = 'cancelado';
            publicar('envio:actualizado', envio);
            await notificar({
                para: 'cliente:' + envio.clienteId, tipo: 'envio', nivel: 'advertencia',
                titulo: 'Envío cancelado · ' + envioId,
                mensaje: 'El centro de despacho canceló tu envío. Puedes solicitar uno nuevo.',
                data: { envioId, estado: 'cancelado' }
            });
            const chofer = Object.values(choferes).find(c => c.vehicleId === vehicleId);
            if (chofer) await notificar({
                para: 'chofer:' + chofer.id, tipo: 'envio', nivel: 'advertencia',
                titulo: 'Envío cancelado · ' + envioId, mensaje: 'Regresa a tu base: el envío fue cancelado por el centro.',
                data: { envioId }
            });
        }
        liberarVehiculo(vehicleId);
        logger.info(`[Admin] Vehículo ${vehicleId} liberado a la fuerza (envío ${envioId})`);
        ack?.({ ok: true, message: 'Vehículo liberado.' });
    }, true);

    socket.on('disconnect', () => {
        logger.info(`[Socket.io] Cliente desconectado: ${socket.id}`);
        for (const [vehicleId, lock] of Object.entries(lockedVehicles)) {
            if (lock.socketId === socket.id) {
                if (lockTimeouts[vehicleId]) { clearTimeout(lockTimeouts[vehicleId]); delete lockTimeouts[vehicleId]; }
                delete lockedVehicles[vehicleId];
                io.emit('vehiculo:desbloqueado', { vehicleId });
                actualizarEstadoVehiculo(vehicleId);
                logger.info(`[Socket.io] Vehículo ${vehicleId} liberado por desconexión`);
            }
        }
    });
};
