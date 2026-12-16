// Notificaciones desde el servicio principal: tiempo real e historial en memoria.
const logger = require('../logger');
const { io } = require('./servidor');
const { notificaciones } = require('./estado');
const { guardarAviso, marcarEnBase, listarAvisos } = require('./avisos');
const { llamar } = require('./interno');

// Solo existe con microservicios; con npm start todo ocurre en este proceso.
const servicio = process.env.NOTIF_URL;

// Envía un aviso ya guardado a quien esté conectado.
function entregar(n) {
    notificaciones.push(n);
    io.to(n.para).emit('notificacion', n);
}

async function notificar(datos) {
    try {
        if (servicio) return await llamar(servicio + '/interno/notificar', datos);
        const n = await guardarAviso(datos);
        entregar(n);
        return n;
    } catch (err) {
        logger.error(`No se pudo guardar el aviso: ${err.message}`);
    }
}

const marcarAvisos = ids => servicio ? llamar(servicio + '/interno/leidas', { ids }) : marcarEnBase(ids);

// Historial para el panel. El servicio de avisos puede tardar en estar listo: se reintenta.
async function cargarHistorial() {
    for (let intento = 1; ; intento++) {
        try {
            const lista = servicio ? await llamar(servicio + '/interno/historial', {}) : await listarAvisos();
            return notificaciones.push(...lista);
        } catch (err) {
            if (intento === 30) return logger.error(`No se pudo cargar el historial de avisos: ${err.message}`);
            await new Promise(r => setTimeout(r, 1000));
        }
    }
}

module.exports = { notificar, entregar, marcarAvisos, cargarHistorial };
