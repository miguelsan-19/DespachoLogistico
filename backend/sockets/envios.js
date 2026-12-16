// Cliente: crear y despachar. Chofer: confirmar la recogida con foto.
const logger = require('../logger');
const Envio = require('../models/Envio');
const { vehicles, choferes, envios, activeDynamicRoutes, vehicleAssignments } = require('../modules/estado');
const { continuarEntrega, liberarVehiculo, tieneChofer, vehiculoEstaOcupado } = require('../modules/flota');
const { notificar } = require('../modules/notificaciones');
const { publicar, iniciarRutaDinamica } = require('../modules/despacho');

module.exports = function ({ socket, usuario, esRol, denegar, guardar, crearEnvio }) {
    // =================================================================
    // ROL CLIENTE & Rutas dinámicas
    // =================================================================
    socket.on('envio:crear', async (data, ack) => {
        try {
            const envio = await crearEnvio(usuario, data || {}, socket.id);
            ack?.({ ok: true, envio });
        } catch (err) {
            ack?.({ ok: false, error: err.status ? err.message : 'No se pudo crear el envío.' });
        }
    });

    socket.on('envio:seleccionar', (data) => {
        if (!esRol('admin') && !esRol('cliente')) return denegar();
        const { envioId } = data || {};
        if (!envioId || !envios[envioId]) return;
        const envio = envios[envioId];
        if (['entregado', 'cancelado'].includes(envio.estado)) {
            return;
        }
        if (esRol('cliente') && envio.clienteId !== usuario.clienteId) return denegar();
        logger.info(`[Socket.io] Pedido ${envioId} seleccionado por ${socket.id}`);
        if (!['pendiente', 'sin_ruta'].includes(envio.estado)) return;
        const elegido = envio.preferredVehicleId;
        if (elegido && (!tieneChofer(elegido) || vehiculoEstaOcupado(elegido))) {
            return denegar(`El vehículo ${elegido} no está disponible. Espera o cambia el vehículo en Editar.`);
        }
        const disponible = elegido || Object.values(choferes).map(c => c.vehicleId)
            .find(v => v && vehicles[v] && !vehiculoEstaOcupado(v));
        if (!disponible) return denegar('No hay vehículos disponibles. Inténtalo más tarde.');
        iniciarRutaDinamica(envioId, disponible);
    });

    // =================================================================
    // ROL CHOFER - Registrar el retiro antes de iniciar el segundo tramo.
    guardar('envio:recoger', async ({ envioId, foto }, ack) => {
        if (typeof envioId !== 'string') return ack?.({ ok: false, error: 'Envío no válido.' });
        const fallo = error => ack?.({ ok: false, error });
        const chofer = choferes[usuario.choferId];
        const vehicleId = chofer?.vehicleId;
        const envio = envios[envioId];
        if (!esRol('chofer') || !vehicleId || !envio || envio.vehicleId !== vehicleId ||
            vehicleAssignments[vehicleId] !== envioId || activeDynamicRoutes[vehicleId]?.envioId !== envioId) {
            return fallo('Este envío no está asignado a tu vehículo.');
        }
        if (envio.estado !== 'recogiendo_pedido') return fallo('El envío no está pendiente de recogida.');
        try {
            if (!Buffer.isBuffer(foto) || foto.length > 800000) throw Error();
            const imagen = require('jpeg-js').decode(foto, {
                maxResolutionInMP: 2, maxMemoryUsageInMB: 64, tolerantDecoding: false
            });
            if (imagen.width < 100 || imagen.height < 100) throw Error();
        } catch {
            return fallo('Adjunta una foto válida y legible del paquete.');
        }
        const cambios = { estado: 'hacia_origen', recogidoEn: Date.now(), recogidoPor: chofer.id };
        const resultado = await Envio.updateOne({ id: envioId, vehicleId, estado: 'recogiendo_pedido' },
            { $set: { ...cambios, fotoRecogida: foto } });
        if (!resultado.modifiedCount) return fallo('La recogida ya cambió de estado. Revisa tu jornada.');
        Object.assign(envio, cambios);
        activeDynamicRoutes[vehicleId].status = envio.estado;
        publicar('envio:actualizado', envio);
        continuarEntrega(vehicleId, envioId);
        ack?.({ ok: true });
        await notificar({
            para: 'cliente:' + envio.clienteId, tipo: 'envio', nivel: 'exito',
            titulo: 'Pedido en camino · ' + envioId,
            mensaje: chofer.nombre.trim().split(/\s+/)[0] + ' ya retiró tu paquete y se dirige al punto de entrega.',
            data: { envioId, estado: envio.estado }
        });
    });

    // ROL CHOFER - Confirmar la entrega al llegar al destino.
    guardar('envio:entregar', async ({ envioId }, ack) => {
        if (typeof envioId !== 'string') return ack?.({ ok: false, error: 'Envío no válido.' });
        const fallo = error => ack?.({ ok: false, error });
        const chofer = choferes[usuario.choferId];
        const vehicleId = chofer?.vehicleId;
        const envio = envios[envioId];
        if (!esRol('chofer') || !vehicleId || !envio || envio.vehicleId !== vehicleId ||
            vehicleAssignments[vehicleId] !== envioId || activeDynamicRoutes[vehicleId]?.envioId !== envioId) {
            return fallo('Este envío no está asignado a tu vehículo.');
        }
        if (envio.estado !== 'entregando_pedido') return fallo('Aún no llegas al punto de entrega.');
        const cambios = { estado: 'entregado', entregadoEn: Date.now(), entregadoPor: chofer.id };
        const resultado = await Envio.updateOne({ id: envioId, vehicleId, estado: 'entregando_pedido' }, { $set: cambios });
        if (!resultado.modifiedCount) return fallo('La entrega ya cambió de estado. Revisa tu jornada.');
        Object.assign(envio, cambios);
        publicar('envio:actualizado', envio);
        liberarVehiculo(vehicleId);
        logger.info(`[Entrega] ${envioId} entregado por ${chofer.id}; vehículo ${vehicleId} liberado`);
        ack?.({ ok: true });
        await notificar({
            para: 'cliente:' + envio.clienteId, tipo: 'envio', nivel: 'exito',
            titulo: 'Entrega completada', mensaje: `Tu envío ${envioId} fue entregado con éxito.`,
            data: { envioId, estado: envio.estado }
        });
    });
};
