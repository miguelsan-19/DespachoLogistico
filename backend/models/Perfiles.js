const mongoose = require('mongoose');

function perfil(coleccion, campos) {
    return new mongoose.Schema({
        usuarioId: { type: String, unique: true, required: true }, // mismo id que la cuenta del servicio de autenticación
        nombre: { type: String, trim: true, required: true },
        demo: Boolean,
        ...campos
    }, { collection: coleccion, versionKey: false });
}

const cliente = perfil('clientes', { telefono: String, empresa: String });
const chofer = perfil('choferes', {
    telefono: String, cedula: String, licencia: String, vehicleId: String
});
chofer.index({ vehicleId: 1 }, { unique: true, partialFilterExpression: { vehicleId: { $type: 'string' } } });

const perfiles = {
    cliente: mongoose.model('Cliente', cliente),
    chofer: mongoose.model('Chofer', chofer)
};

module.exports = { perfiles };
