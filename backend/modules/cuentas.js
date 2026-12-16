// El servicio principal no guarda cuentas: las pide al servicio de autenticación (AUTH_URL).
// Con un solo proceso (npm start) las crea directamente en la misma base.
const { perfiles } = require('../models/Perfiles');
const { clientes } = require('./estado');
const { io } = require('./servidor');
const { llamar } = require('./interno');

const remoto = () => process.env.AUTH_URL;

async function crear(cuenta, username, password) {
    if (remoto()) return llamar(remoto() + '/interno/cuentas', { ...cuenta, username, password });
    return require('../models/Usuario').registrar(cuenta, username, password);
}

async function eliminar(id, rol) {
    if (remoto()) return llamar(remoto() + '/interno/cuentas/eliminar', { id, rol });
    return require('../models/Usuario').eliminar(id, rol);
}

async function renombrar(id, nombre) {
    if (remoto()) return llamar(remoto() + '/interno/cuentas/renombrar', { id, nombre });
    return require('../models/Usuario').updateOne({ _id: id }, { $set: { nombre } });
}

// Ficha de un cliente que se registró (con correo o con Google).
async function registrarCliente(cuenta) {
    await perfiles.cliente.updateOne({ usuarioId: cuenta.id },
        { $setOnInsert: { nombre: cuenta.nombre, telefono: '', empresa: '' } }, { upsert: true });
    clientes[cuenta.id] = { id: cuenta.id, nombre: cuenta.nombre, telefono: '', empresa: '' };
    io.to('rol:admin').emit('cliente:creado', clientes[cuenta.id]);
}

module.exports = { crear, eliminar, renombrar, registrarCliente };
