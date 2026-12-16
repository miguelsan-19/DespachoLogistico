// Incidencias: las reporta el chofer y las responde el administrador.
const V = require('../validacion');
const { randomUUID } = require('node:crypto');
const { Incidencia } = require('../models/Operacion');
const { vehicles, novedades, choferes, envios, vehicleAssignments } = require('../modules/estado');
const { io } = require('../modules/servidor');
const { notificar } = require('../modules/notificaciones');

module.exports = function ({ usuario, esRol, denegar, guardar }) {
    // ---- Incidencias / novedades: gestión del admin ----
    guardar('incidencia:responder', async (data, ack) => {
        if (!esRol('admin')) return denegar();
        const { id } = data || {};
        const nov = typeof id === 'string' && novedades.find(n => n.id === id);
        if (!nov) return ack?.({ ok: false, error: 'Novedad no encontrada.' });
        const estado = V.opcion(data.estado || 'resuelta', 'El estado', V.ESTADOS_INCIDENCIA);
        const respuesta = V.texto(data.respuesta, 'La respuesta', { min: 3, max: 500, opcional: estado !== 'resuelta' });
        const cambios = { estado, respuesta, respondidaEn: Date.now() };
        await Incidencia.updateOne({ id }, { $set: cambios }, { runValidators: true });
        Object.assign(nov, cambios);
        let destinoCliente = null;
        if (nov.envioId && envios[nov.envioId]) destinoCliente = `cliente:${envios[nov.envioId].clienteId}`;
        const emisor = io.to('rol:admin').to(`chofer:${nov.choferId}`);
        (destinoCliente ? emisor.to(destinoCliente) : emisor).emit('novedad:actualizada', nov);
        await notificar({
            para: `chofer:${nov.choferId}`,
            tipo: 'novedad',
            nivel: nov.estado === 'resuelta' ? 'exito' : 'info',
            titulo: nov.estado === 'resuelta' ? 'Tu novedad fue resuelta' : 'El centro respondió tu novedad',
            mensaje: respuesta || 'Revisa el detalle en tu historial de novedades.',
            data: { novedadId: id }
        });
        ack?.({ ok: true, novedad: nov });
    }, true);

    const AFECTAN_ENTREGA = ['accidente', 'falla_mecanica', 'trafico', 'retraso'];
    guardar('novedad:reportar', async (data, ack) => {
        if (!esRol('chofer')) return denegar();
        const tipo = V.opcion(data.tipo, 'El tipo de novedad', V.TIPOS_NOVEDAD);
        const prioridad = V.opcion(data.prioridad || 'media', 'La prioridad', V.PRIORIDADES);
        const descripcion = V.texto(data.descripcion, 'La descripción', { min: 5, max: 500 });

        const chofer = choferes[usuario.choferId];
        const vehicleId = chofer?.vehicleId || null;
        const envioId = vehicleId ? vehicleAssignments[vehicleId] || null : null;
        const ubicacion = vehicleId && vehicles[vehicleId] ? { lat: vehicles[vehicleId].lat, lng: vehicles[vehicleId].lng } : null;

        const nov = {
            id: `NV${randomUUID()}`,
            choferId: usuario.choferId,
            choferNombre: chofer?.nombre || usuario.nombre,
            vehicleId,
            envioId,
            tipo,
            prioridad,
            descripcion,
            ubicacion,
            estado: 'abierta',
            respuesta: null,
            timestamp: Date.now()
        };
        await Incidencia.create(nov);
        novedades.push(nov);
        io.to('rol:admin').to(`chofer:${nov.choferId}`).emit('novedad:nueva', nov);
        if (envioId) {
            const envioRef = envios[envioId];
            if (envioRef) io.to(`cliente:${envioRef.clienteId}`).emit('novedad:nueva', nov);
        }

        const nivelMap = { baja: 'info', media: 'info', alta: 'advertencia', critica: 'peligro' };
        await notificar({
            para: 'rol:admin',
            tipo: 'novedad',
            nivel: nivelMap[nov.prioridad] || 'info',
            titulo: `Novedad reportada por ${nov.choferNombre}`,
            mensaje: nov.descripcion,
            data: { novedadId: nov.id, vehicleId, prioridad: nov.prioridad }
        });

        if (envioId && AFECTAN_ENTREGA.includes(tipo)) {
            const envio = envios[envioId];
            if (envio) {
                await notificar({
                    para: `cliente:${envio.clienteId}`,
                    tipo: 'novedad',
                    nivel: 'advertencia',
                    titulo: 'Novedad en tu envío',
                    mensaje: `Tu envío ${envioId} presentó un inconveniente: ${nov.descripcion}`,
                    data: { envioId, novedadId: nov.id }
                });
            }
        }
        ack?.({ ok: true, novedad: nov });
    }, true);
};
