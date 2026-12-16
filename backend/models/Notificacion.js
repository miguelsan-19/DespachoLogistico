const mongoose = require('mongoose');

// Pertenece al servicio de notificaciones (su propia base de datos).
const esquema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    para: { type: String, required: true, index: true }, tipo: String, nivel: String,
    titulo: String, mensaje: String, data: mongoose.Schema.Types.Mixed,
    leida: { type: Boolean, default: false }, timestamp: Number
}, { collection: 'notificaciones', versionKey: false, id: false });

module.exports = mongoose.model('Notificacion', esquema);
