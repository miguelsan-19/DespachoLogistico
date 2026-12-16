const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const schema = new mongoose.Schema({
    _id: String, // C1, CH1 o identificador generado al registrar
    username: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
    contrasena: { type: String, select: false },
    googleId: { type: String, unique: true, sparse: true }, // 'sub' de Google (OAuth 2.0)
    nombre: { type: String, trim: true, required: true },
    rol: { type: String, enum: ['admin', 'cliente', 'chofer'], required: true },
    version: { type: Number, default: 0 },
    recovery: { type: String, select: false },
    vence: Date,
    demo: Boolean
});

// Solo la cuenta: las fichas (teléfono, cédula, vehículo...) son del servicio principal.
schema.methods.publico = async function () {
    return {
        id: this.id, username: this.username, nombre: this.nombre, rol: this.rol,
        clienteId: this.rol === 'cliente' ? this.id : null,
        choferId: this.rol === 'chofer' ? this.id : null
    };
};

schema.statics.registrar = async function ({ _id, rol, nombre, demo }, username, password) {
    const cuenta = new this({ _id, rol, nombre, demo });
    if (username || password) {
        if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' ||
            (!demo && password.length < 8) || Buffer.byteLength(password) > 72) {
            throw Object.assign(Error('Ingresa usuario y contraseña de 8 a 72 bytes.'), { status: 400 });
        }
        cuenta.username = username;
        cuenta.contrasena = await bcrypt.hash(password, 10);
    }
    return cuenta.save();
};

schema.statics.eliminar = (id, rol) => mongoose.model('Usuario').deleteOne({ _id: id, rol });

module.exports = mongoose.model('Usuario', schema);
