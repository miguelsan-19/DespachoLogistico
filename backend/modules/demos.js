// Cuentas de demostración (DEMO=true). Cada servicio crea solo su parte.
const Usuario = require('../models/Usuario');
const { perfiles } = require('../models/Perfiles');

const demos = [
    ['A1', 'admin', 'Administrador', 'admin'],
    ['C1', 'juan', 'Juan Pérez', 'cliente'],
    ['CH1', 'carlos', 'Carlos Mendoza', 'chofer', 'V001'],
    ['CH2', 'maria', 'María López', 'chofer', 'V002'],
    ['CH3', 'pedro', 'Pedro Gómez', 'chofer', 'V003']
];
const activo = () => process.env.DEMO === 'true';

// Servicio de autenticación: las cuentas con su contraseña.
async function sembrarCuentas() {
    await Usuario.createIndexes();
    await migrarNombres();
    if (!activo()) return;
    for (const [_id, username, nombre, rol] of demos) {
        if (!await Usuario.exists({ _id })) {
            await Usuario.registrar({ _id, nombre, rol, demo: true }, username, rol === 'admin' ? 'admin123' : '1234');
        }
    }
}

// Servicio principal: las fichas de las cuentas demo.
async function sembrarFichas() {
    if (!activo()) return;
    for (const [usuarioId, , nombre, rol, vehicleId] of demos) {
        if (perfiles[rol] && !await perfiles[rol].exists({ usuarioId })) {
            await perfiles[rol].create({ usuarioId, nombre, vehicleId, demo: true });
        }
    }
}

// Bases anteriores a la separación: el nombre estaba solo en la ficha (misma base de datos).
async function migrarNombres() {
    const db = Usuario.db;
    for await (const cuenta of Usuario.collection.find({ nombre: { $exists: false } }, { projection: { rol: 1 } })) {
        const coleccion = { cliente: 'clientes', chofer: 'choferes', admin: 'administradores' }[cuenta.rol];
        const ficha = coleccion && await db.collection(coleccion).findOne({ usuarioId: cuenta._id }, { projection: { nombre: 1 } });
        await Usuario.collection.updateOne({ _id: cuenta._id }, { $set: { nombre: ficha?.nombre || 'Usuario' } });
    }
}

module.exports = { sembrarCuentas, sembrarFichas };
