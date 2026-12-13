const mongoose = require('mongoose');

function perfil(coleccion, campos) {
    return new mongoose.Schema({
        usuarioId: { type: String, ref: 'Usuario', unique: true, required: true },
        nombre: { type: String, trim: true, required: true },
        ...campos
    }, { collection: coleccion, versionKey: false });
}

const cliente = perfil('clientes', { telefono: String, empresa: String });
const chofer = perfil('choferes', {
    telefono: String, cedula: String, licencia: String, vehicleId: String
});
chofer.index({ vehicleId: 1 }, { unique: true, partialFilterExpression: { vehicleId: { $type: 'string' } } });
const admin = perfil('administradores', { telefono: String, permisos: [String] });

const perfiles = {
    cliente: mongoose.model('Cliente', cliente),
    chofer: mongoose.model('Chofer', chofer),
    admin: mongoose.model('Administrador', admin)
};

// La misma clave del usuario identifica la ficha en el portal y en los envíos.
async function migrarPerfiles(Usuario) {
    await Promise.all(Object.values(perfiles).map(modelo => modelo.init()));
    const campos = ['nombre', 'telefono', 'empresa', 'cedula', 'licencia', 'vehicleId', 'permisos'];
    const projection = { rol: 1, ...Object.fromEntries(campos.map(k => [k, 1])) };
    for await (const original of Usuario.collection.find({ nombre: { $exists: true } }, { projection })) {
        const { _id, rol, ...datos } = original;
        const Modelo = perfiles[rol];
        if (!Modelo) throw Error('Rol sin perfil');
        const ficha = new Modelo({ usuarioId: _id, ...datos });
        await ficha.validate();
        await Modelo.updateOne({ usuarioId: _id }, { $setOnInsert: ficha.toObject() }, { upsert: true });
        const guardado = await Modelo.findOne({ usuarioId: _id }).lean();
        // Retirar del documento anterior únicamente campos ya copiados sin cambios.
        const copiados = Object.keys(datos).filter(k => JSON.stringify(guardado[k]) === JSON.stringify(datos[k]));
        if (copiados.length) {
            await Usuario.collection.updateOne({ _id, ...datos }, {
                $unset: Object.fromEntries(copiados.map(k => [k, '']))
            });
        }
    }
}

module.exports = { perfiles, migrarPerfiles };
