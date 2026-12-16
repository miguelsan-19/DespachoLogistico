// Centro de Despacho Logístico
// Combina: API REST + MongoDB, WebSockets (Socket.io) para el dashboard en vivo y un socket UDP
// crudo para recibir la telemetría del simulador de flota y enviar comandos de ruta dinámica.
//
// Flujo:
// 1. Telemetría: Simulador (UDP -> 41234) -> Gateway UDP -> Socket.io -> Dashboard Web
// 2. Control Dinámico: Dashboard Web -> Socket.io -> Servidor (UDP -> 41235) -> Simulador

const express = require('express');
const http = require('http');
const path = require('path');
const socketIO = require('socket.io');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const config = path.join(__dirname, '.env');
if (fs.existsSync(config)) process.loadEnvFile(config);
const Usuario = require('./models/Usuario');
const Envio = require('./models/Envio');
const { perfiles, migrarPerfiles } = require('./models/Perfiles');
const { Vehiculo, Ruta, Incidencia, Notificacion } = require('./models/Operacion');
const { instalarAuth } = require('./routes/auth');
const instalarEnvios = require('./routes/envios');
const { streetRoute, routeCommand } = require('./routing');
const logger = require('./logger');
const V = require('./validacion');
const morganMiddleware = require('./logger/morganMiddleware');
const dgram = require('dgram'); // Módulo nativo de Node.js para sockets UDP

const app = express();
const server = http.createServer(app);
const io = socketIO(server);

// ---------------------------------------------------------------------
app.use(morganMiddleware);
app.use(express.json());
instalarAuth(app, io, cuenta => {
    clientes[cuenta.id] = { id: cuenta.id, nombre: cuenta.nombre, telefono: '', empresa: '' };
    io.to('rol:admin').emit('cliente:creado', clientes[cuenta.id]);
});
app.get(['/', '/index.html'], (req, res) => res.redirect('/dashboard'));
app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, '../frontend', 'index.html')));
app.get('/config-demo', (req, res) => res.json({ demo: process.env.DEMO === 'true' }));
app.use(express.static(path.join(__dirname, '../frontend'), { index: false }));

// Estado en memoria de los vehículos y módulos
// ---------------------------------------------------------------------
const vehicles = {}; // telemetría en vivo: vehicleId -> { lat, lng, speed, status, envioId, lastUpdate }

// Información administrable del vehículo (ficha técnica, no telemetría)
const vehiculosInfo = {}; // vehicleId -> { id, placa, marca, modelo, tipo, capacidadKg, baseLat, baseLng }
function cargarVehiculo({ id, ...datos }) {
    vehiculosInfo[id] = { id, ...datos };
    vehicles[id] = { vehicleId: id, lat: datos.baseLat, lng: datos.baseLng, speed: 0, status: 'detenido', lastUpdate: Date.now() };
}
const bases = [
    { id: 'V001', placa: 'PBA-1234', marca: 'Chevrolet', modelo: 'NHR', tipo: 'Camioneta', capacidadKg: 1200, baseLat: -0.2295, baseLng: -78.5243 },
    { id: 'V002', placa: 'PCD-5678', marca: 'Hino', modelo: '300', tipo: 'Furgoneta', capacidadKg: 2500, baseLat: -0.1807, baseLng: -78.4678 },
    { id: 'V003', placa: 'PEF-9012', marca: 'Kia', modelo: 'K2700', tipo: 'Camión', capacidadKg: 3000, baseLat: -0.3000, baseLng: -78.4600 }
];
let nextVehiculoId = 4;

const novedades = []; // Lista de novedades/incidencias reportadas por choferes

const clientes = {};
const choferes = {};
async function cargarDatos() {
    await Promise.all([Usuario, Envio, Vehiculo, Ruta, Incidencia, Notificacion].map(m => m.init()));
    await migrarPerfiles(Usuario);
    const flotaInicial = !await Vehiculo.exists({}) &&
        (!await Usuario.exists({ demo: true }) || await perfiles.chofer.exists({ vehicleId: { $type: 'string' } }));
    if (flotaInicial) await Vehiculo.insertMany(bases);
    for (const ficha of await Vehiculo.find({}, '-_id').lean()) {
        cargarVehiculo(ficha);
        if (/^V\d+$/.test(ficha.id)) nextVehiculoId = Math.max(nextVehiculoId, Number(ficha.id.slice(1)) + 1);
    }
    if (process.env.DEMO === 'true' && !await Usuario.exists({ demo: true })) {
        const demos = [
            ['A1', 'admin', 'Administrador', 'admin'],
            ['C1', 'juan', 'Juan Pérez', 'cliente'],
            ['CH1', 'carlos', 'Carlos Mendoza', 'chofer', 'V001'],
            ['CH2', 'maria', 'María López', 'chofer', 'V002'],
            ['CH3', 'pedro', 'Pedro Gómez', 'chofer', 'V003']
        ];
        for (const [_id, username, nombre, rol, vehicleId] of demos) {
            if (!await Usuario.exists({ _id })) {
                await Usuario.registrar({ _id, nombre, rol, vehicleId, demo: true }, username, rol === 'admin' ? 'admin123' : '1234');
            }
        }
    }
    const filtro = process.env.DEMO === 'true' ? {} : { demo: { $ne: true } };
    const ids = await Usuario.distinct('_id', filtro);
    for (const [rol, lista] of [['cliente', clientes], ['chofer', choferes]]) {
        const fichas = await perfiles[rol].find({ usuarioId: { $in: ids } }, '-_id').lean();
        for (const { usuarioId, ...perfil } of fichas) lista[usuarioId] = { id: usuarioId, ...perfil };
    }
    for (const ruta of await Ruta.find({}, '-_id').lean()) {
        rutas[ruta.id] = ruta;
        if (/^R\d+$/.test(ruta.id)) nextRutaId = Math.max(nextRutaId, Number(ruta.id.slice(1)) + 1);
    }
    for (const n of await Incidencia.find({}, '-_id').sort({ timestamp: 1 }).lean()) novedades.push(n);
    for (const n of await Notificacion.find({}, '-_id').sort({ timestamp: 1 }).lean()) notificaciones.push(n);
    // Tras un reinicio se puede volver a despachar un viaje interrumpido.
    await Envio.updateMany({ estado: { $in: ['calculando','hacia_pedido','recogiendo_pedido','hacia_origen'] } },
        { $set: { estado: 'pendiente', vehicleId: null }, $unset: { legs: 1, waypoints: 1 } });
    for (const e of await Envio.find({}, '-_id').lean()) envios[e.id] = e;
}

const rutas = {};          // rutaId -> { id, nombre, origen, destino, vehicleId, choferId, estado }
const envios = {};         // envioId -> { id, clienteId, descripcion, origen, destino, origenCoords, pedidoCoords, vehicleId, estado }
const lockedVehicles = {}; // vehicleId -> { vehicleId, clienteId, socketId, lockedAt }
const lockTimeouts = {};   // vehicleId -> timeoutId (temporizador de 15 segundos para confirmar pedido)
const activeDynamicRoutes = {}; // vehicleId -> { vehicleId, envioId, waypoints, status }
const vehicleAssignments = {}; // Permanecen ocupados hasta que el administrador los libere.

// Estado visible de cada vehículo
const vehicleStatuses = {};

let nextRutaId = 1;


// ---------------------------------------------------------------------
// NOTIFICACIONES (tiempo real + historial)
// ---------------------------------------------------------------------
const notificaciones = []; // historial completo: { id, para: 'rol:admin'|'cliente:C1'|'chofer:CH1', tipo, nivel, titulo, mensaje, data, leida, timestamp }


async function notificar({ para, tipo, nivel, titulo, mensaje, data }) {
    const n = {
        id: `N${randomUUID()}`,
        para,
        tipo,
        nivel: nivel || 'info', // info | exito | advertencia | peligro
        titulo,
        mensaje,
        data: data || null,
        leida: false,
        timestamp: Date.now()
    };
    try {
        await Notificacion.create(n);
    } catch (err) {
        logger.error(`No se pudo guardar el aviso: ${err.message}`);
        return;
    }
    notificaciones.push(n);
    io.to(para).emit('notificacion', n);
    return n;
}

// ---------------------------------------------------------------------
// GATEWAY UDP (Lab 1: Sockets Datagrama crudos)
// ---------------------------------------------------------------------
function continuarEntrega(vehicleId, envioId) {
    const comando = Buffer.from(JSON.stringify({ type: 'pickup_confirmed', vehicleId, envioId }));
    udpServer.send(comando, SIMULATOR_UDP_PORT, SIMULATOR_HOST);
}

const UDP_PORT = Number(process.env.GATEWAY_PORT || 41234);             // Puerto donde este backend escucha telemetría
const SIMULATOR_UDP_PORT = Number(process.env.SIMULATOR_PORT || 41235);    // Puerto donde el simulador escucha comandos
const SIMULATOR_HOST = process.env.SIMULATOR_HOST || 'localhost';

const udpServer = dgram.createSocket('udp4');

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
        if (['hacia_origen', 'entregado'].includes(status) && estado !== 'hacia_origen') return;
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
    if (envioId && envios[envioId] && ['hacia_pedido','recogiendo_pedido','hacia_origen','entregado'].includes(status)) {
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
            if (status === 'entregado') {

                const envio = envios[envioId];

                // Notificar al cliente que su pedido llegó.
                await notificar({
                    para: `cliente:${envio.clienteId}`,
                    tipo: 'envio',
                    nivel: 'exito',
                    titulo: 'Entrega completada',
                    mensaje: `Tu envío ${envioId} fue entregado con éxito.`,
                    data: { envioId }
                });

                // Liberación automática del vehículo al completar la entrega.
                if (liberarVehiculo(vehicleId)) {
                    logger.info(`[Entrega] Vehículo ${vehicleId} liberado automáticamente`);
                }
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

const crearEnvio = instalarEnvios(app, {
    envios, reservar, liberar, publicar, despachar: iniciarRutaDinamica, notificar, tieneChofer,
    capacidad: id => vehiculosInfo[id]?.capacidadKg
});
app.use('/api/logs', require('./routes/logs'));
// Ninguna ruta anterior respondió.
app.use((req, res) => {
    logger.warn(`Ruta no encontrada: ${req.method} ${req.originalUrl.split('?')[0]}`);
    res.status(404).json({ error: 'Ruta no encontrada.' });
});
app.use((err, req, res, next) => {
    let status = err.status || 500;
    let error = err.status ? err.message : 'No se pudo completar la operación.';
    if (err.code === 11000) [status, error] = [409, 'Usuario ya registrado.'];
    else if (err.name === 'ValidationError' || err.type === 'entity.parse.failed') [status, error] = [400, 'Datos inválidos.'];
    // En errores del cliente no se anota err.message: puede traer correos o contraseñas.
    const origen = `${req.method} ${req.originalUrl.split('?')[0]} ${status}`;
    if (status < 500) logger.warn(`${origen} - ${error}`);
    else logger.error(`${origen} - ${err.stack || err.message}`);
    res.status(status).json({ error });
});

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

// ---------------------------------------------------------------------
// WEBSOCKETS (Socket.io): Gestión de clientes, choferes y eventos
// ---------------------------------------------------------------------
let colaCatalogo = Promise.resolve();
io.on('connection', (socket) => {
    const usuario = socket.data.usuario;
    socket.join('usuario:' + usuario.id);
    const esRol = rol => usuario.rol === rol;
    const denegar = (msg) => socket.emit('operacion:rechazada', { message: msg || 'No tienes permisos para realizar esta acción.' });
    logger.info(`[Socket.io] Cliente conectado: ${socket.id} (${usuario.id}, ${usuario.rol})`);

    socket.join(`rol:${usuario.rol}`);
    if (usuario.clienteId) socket.join(`cliente:${usuario.clienteId}`);
    if (usuario.choferId) socket.join(`chofer:${usuario.choferId}`);

    const esDestinatario = n =>
        n.para === `rol:${usuario.rol}` ||
        (usuario.clienteId && n.para === `cliente:${usuario.clienteId}`) ||
        (usuario.choferId && n.para === `chofer:${usuario.choferId}`);
    const misNotificaciones = notificaciones.filter(esDestinatario).slice(-50);

    // Cada rol ve solo las novedades que le corresponden: el admin todas,
    // el chofer solo las suyas, el cliente solo las de sus propios envíos.
    let novedadesVisibles = novedades;
    if (usuario.rol === 'chofer') {
        novedadesVisibles = novedades.filter(n => n.choferId === usuario.choferId);
    } else if (usuario.rol === 'cliente') {
        const misEnvioIds = new Set(Object.values(envios).filter(e => e.clienteId === usuario.clienteId).map(e => e.id));
        novedadesVisibles = novedades.filter(n => n.envioId && misEnvioIds.has(n.envioId));
    }

    // Estado inicial: snapshot de todo lo que existe hasta ahora
    const visible = e => e && (esRol('admin') || e.clienteId === usuario.clienteId ||
        (esRol('chofer') && e.vehicleId && e.vehicleId === choferes[usuario.choferId]?.vehicleId));
    socket.emit('init', {
        vehicles,
        vehiculosInfo,
        novedades: novedadesVisibles,
        clientes: esRol('admin') ? clientes : {},
        choferes: esRol('admin') ? choferes : Object.fromEntries(Object.values(choferes).map(({id,nombre,vehicleId}) => [id,{id,nombre,vehicleId}])),
        rutas: esRol('admin') ? rutas : {},
        envios: Object.fromEntries(Object.entries(envios).filter(([, e]) => visible(e))),
        lockedVehicles,
        vehicleStatuses,
        activeDynamicRoutes: Object.fromEntries(Object.entries(activeDynamicRoutes).filter(([, r]) => visible(envios[r.envioId]))),
        notificaciones: misNotificaciones,
        usuario
    });

    // Serializar cambios del catálogo para conservar las validaciones entre escrituras.
    function guardar(evento, handler, catalogo = false) {
        socket.on(evento, (datos, ack) => {
            if (typeof datos === 'function') { ack = datos; datos = {}; }
            if (typeof ack !== 'function') ack = undefined;
            const tarea = async () => {
                try {
                    await handler(datos || {}, ack);
                } catch (err) {
                    // Los errores de validación (status 400/409) se devuelven tal cual al usuario.
                    if (err.status) {
                        logger.warn(`[Socket.io] ${evento} rechazado: ${err.message}`);
                    } else {
                        logger.error(`[Socket.io] ${evento}: ${err.code === 11000 || err.name === 'ValidationError' ? err.name : err.message}`);
                    }
                    const error = err.status ? err.message : err.code === 11000 ? 'Registro duplicado.' :
                        err.name === 'ValidationError' ? 'Datos inválidos.' : 'No se pudo guardar el cambio.';
                    if (typeof ack === 'function') ack({ ok: false, error });
                    else denegar(error);
                }
            };
            if (catalogo) colaCatalogo = colaCatalogo.then(tarea);
            else tarea();
        });
    }

    async function marcarLeidas(lista, ack) {
        const ids = lista.filter(esDestinatario).filter(n => !n.leida).map(n => n.id);
        if (ids.length) {
            await Notificacion.updateMany({ id: { $in: ids } }, { $set: { leida: true } });
            const cambios = new Set(ids);
            for (const n of lista) if (cambios.has(n.id)) n.leida = true;
        }
        ack?.({ ok: true });
    }
    guardar('notificacion:leer', ({ id }, ack) => marcarLeidas(notificaciones.filter(n => n.id === id), ack));
    guardar('notificaciones:leer_todas', (_, ack) => marcarLeidas(notificaciones, ack));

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
        const ficha = { id: `V${String(nextVehiculoId).padStart(3, '0')}`, ...validarVehiculo(data) };
        await Vehiculo.create(ficha);
        nextVehiculoId++;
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
                        await Usuario.eliminarConPerfil(id, rol);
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
                        await Usuario.registrar({ _id: id, rol, ...perfil }, datos.username, datos.password);
                    } else {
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
        const ruta = { id: `R${nextRutaId}`, ...validarRuta(data) };
        await Ruta.create(ruta);
        nextRutaId++;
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
});

const PORT = process.env.PORT || 3000;
async function iniciar() {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
    await cargarDatos();
    udpServer.bind(UDP_PORT);
    server.listen(PORT, () => logger.info('Centro de Despacho Logístico disponible en http://localhost:' + server.address().port));
}

iniciar().catch(err => {
    logger.error(`No se pudo iniciar. Verifica MongoDB y backend/.env. ${err.name} ${err.code || ''}`);
    process.exit(1);
});
