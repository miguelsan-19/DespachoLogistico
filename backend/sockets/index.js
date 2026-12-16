// Conexión de Socket.io: estado inicial y registro de los eventos.
const logger = require('../logger');
const { vehicles, vehiculosInfo, novedades, clientes, choferes, rutas, envios, lockedVehicles, activeDynamicRoutes, vehicleStatuses, notificaciones } = require('../modules/estado');
const { io } = require('../modules/servidor');
const { marcarAvisos } = require('../modules/notificaciones');

const reservas = require('./reservas');
const catalogo = require('./catalogo');
const eventosEnvios = require('./envios');
const eventosNovedades = require('./novedades');

let colaCatalogo = Promise.resolve();

module.exports = function (crearEnvio) {
io.on('connection', (socket) => {
    const usuario = socket.data.usuario;
    socket.join('usuario:' + usuario.id);
    const esRol = rol => usuario.rol === rol;
    const denegar = (msg) => {
        // Sin mensaje propio es un intento sin permiso de rol.
        if (!msg) logger.warn(`[Auth] Acción no permitida por Socket.io: ${usuario.id} (${usuario.rol})`);
        socket.emit('operacion:rechazada', { message: msg || 'No tienes permisos para realizar esta acción.' });
    };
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
            await marcarAvisos(ids);
            const cambios = new Set(ids);
            for (const n of lista) if (cambios.has(n.id)) n.leida = true;
        }
        ack?.({ ok: true });
    }
    guardar('notificacion:leer', ({ id }, ack) => marcarLeidas(notificaciones.filter(n => n.id === id), ack));
    guardar('notificaciones:leer_todas', (_, ack) => marcarLeidas(notificaciones, ack));

    const contexto = { socket, usuario, esRol, denegar, guardar, crearEnvio };
    reservas(contexto);
    catalogo(contexto);
    eventosNovedades(contexto);
    eventosEnvios(contexto);
});
};
