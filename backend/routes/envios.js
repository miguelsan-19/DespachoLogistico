const { randomBytes } = require('node:crypto');
const Envio = require('../models/Envio');
const { manejar } = require('./auth');
const logger = require('../logger');

function error(status, mensaje) {
    throw Object.assign(Error(mensaje), { status });
}

function campos(body, tieneChofer) {
    const datos = {};
    if (body.preferredVehicleId !== undefined) {
        const id = body.preferredVehicleId;
        if (id !== null && id !== '' && (typeof id !== 'string' || !tieneChofer(id))) {
            error(400, 'Elige un vehículo registrado con chofer.');
        }
        datos.preferredVehicleId = id || null;
    }
    for (const campo of ['descripcion', 'origen', 'destino']) {
        if (body[campo] === undefined) continue;
        if (typeof body[campo] !== 'string' || !body[campo].trim()) error(400, 'Campo inválido: ' + campo);
        datos[campo] = body[campo].trim();
    }
    if (body.pesoKg != null && body.pesoKg !== '') {
        datos.pesoKg = Number(body.pesoKg);
        if (!(datos.pesoKg > 0 && Number.isFinite(datos.pesoKg))) error(400, 'Peso inválido.');
    }
    for (const campo of ['pedidoCoords', 'origenCoords']) {
        if (body[campo] === undefined) continue;
        const { lat, lng } = body[campo] || {};
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
            error(400, 'Coordenadas inválidas.');
        }
        datos[campo] = { lat, lng };
    }
    return datos;
}

function instalarEnvios(app, { envios, reservar, liberar, publicar, despachar, notificar, tieneChofer }) {
    // El mismo servicio atiende el formulario, Postman y los eventos Socket.io.
    async function crear(usuario, body, socketId) {
        if (usuario.rol !== 'cliente') error(403, 'Se requiere una cuenta de cliente.');
        const datos = campos(body, tieneChofer);
        if (!datos.descripcion || !datos.origen || !datos.destino) error(400, 'Completa descripción, origen y destino.');
        const id = 'E' + randomBytes(6).toString('hex');
        const vehicleId = body.vehicleId || null;
        if (vehicleId) {
            datos.preferredVehicleId = vehicleId;
            if (!datos.origenCoords || !datos.pedidoCoords) error(400, 'Marca ambos puntos en el mapa.');
            reservar(vehicleId, id, usuario, socketId);
        }
        const envio = { ...datos, id, clienteId: usuario.clienteId, vehicleId, estado: 'pendiente', creadoEn: Date.now() };
        try {
            await Envio.create(envio);
        } catch (err) {
            if (vehicleId) liberar(vehicleId, id);
            throw err;
        }
        envios[id] = envio;
        logger.info(`[Envíos] Creado ${id} por el cliente ${envio.clienteId}`);
        publicar('envio:creado', envio);
        const aviso = notificar({ para: 'rol:admin', tipo: 'envio', titulo: 'Nuevo envío solicitado',
            mensaje: usuario.nombre + ' solicitó el envío ' + id, data: { envioId: id } });
        if (vehicleId) despachar(id, vehicleId);
        await aviso;
        return envio;
    }

    const base = '/api/envios';
    app.use(base, (req, res, next) => {
        if (req.usuario.rol !== 'cliente') return res.status(403).json({ error: 'Solo clientes.' });
        next();
    });
    app.post(base, manejar(async (req, res) => {
        res.status(201).json(await crear(req.usuario, req.body, req.body.socketId));
    }));
    app.get(base, manejar(async (req, res) => {
        res.json(await Envio.find({ clienteId: req.usuario.clienteId }, '-_id').sort({ creadoEn: -1 }).lean());
    }));
    const item = base + '/:id';
    app.get(item, manejar(async (req, res) => {
        const envio = await Envio.findOne({ id: req.params.id, clienteId: req.usuario.clienteId }, '-_id').lean();
        if (!envio) error(404, 'Envío no encontrado.');
        res.json(envio);
    }));
    const modificar = eliminar => manejar(async (req, res) => {
        const envio = envios[req.params.id];
        if (!envio || envio.clienteId !== req.usuario.clienteId) error(404, 'Envío no encontrado.');
        if (!['pendiente', 'sin_ruta'].includes(envio.estado)) error(409, 'El envío ya se está procesando.');
        const cambios = eliminar ? null : campos(req.body, tieneChofer);
        if (!eliminar && !Object.keys(cambios).length) error(400, 'Faltan campos editables.');
        const filtro = { id: envio.id, clienteId: envio.clienteId, estado: envio.estado };
        envio.estado = 'editando';
        try {
            const resultado = eliminar ? await Envio.deleteOne(filtro) :
                await Envio.updateOne(filtro, { $set: cambios }, { runValidators: true });
            if (!(resultado.deletedCount || resultado.matchedCount)) error(409, 'El envío cambió. Actualiza la página.');
        } finally {
            envio.estado = filtro.estado;
        }
        if (eliminar) {
            delete envios[envio.id];
            logger.info(`[Envíos] Eliminado ${envio.id} por el cliente ${envio.clienteId}`);
            publicar('envio:eliminado', envio);
            return res.status(204).end();
        }
        Object.assign(envio, cambios);
        logger.info(`[Envíos] Editado ${envio.id} (${Object.keys(cambios).join(', ')})`);
        publicar('envio:actualizado', envio);
        res.json(envio);
    });
    app.put(item, modificar(false));
    app.delete(item, modificar(true));
    return crear;
}

module.exports = instalarEnvios;
