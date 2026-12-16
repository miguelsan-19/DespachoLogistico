// Persistencia de las notificaciones. La usa el servicio que sea dueño de ellas.
const { randomUUID } = require('node:crypto');
const Notificacion = require('../models/Notificacion');

async function guardarAviso({ para, tipo, nivel, titulo, mensaje, data }) {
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
    await Notificacion.create(n);
    return n;
}

const marcarEnBase = ids => Notificacion.updateMany({ id: { $in: ids } }, { $set: { leida: true } });

const listarAvisos = () => Notificacion.find({}, '-_id').sort({ timestamp: 1 }).lean();

module.exports = { guardarAviso, marcarEnBase, listarAvisos };
