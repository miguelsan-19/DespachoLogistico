const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { perfiles } = require('./Perfiles');

const schema = new mongoose.Schema({
    _id: String, // C1, CH1 o identificador generado al registrar
    username: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
    contrasena: { type: String, select: false },
    googleId: { type: String, unique: true, sparse: true }, // 'sub' de Google (OAuth 2.0)
    rol: { type: String, enum: ['admin', 'cliente', 'chofer'], required: true },
    version: { type: Number, default: 0 },
    recovery: { type: String, select: false },
    vence: Date,
    demo: Boolean
});

schema.methods.publico = async function () {
    const ficha = await perfiles[this.rol].findOne({ usuarioId: this.id }, 'nombre').lean();
    if (!ficha) throw Error('Perfil de usuario ausente.');
    return {
        id: this.id, username: this.username, nombre: ficha.nombre, rol: this.rol,
        clienteId: this.rol === 'cliente' ? this.id : null,
        choferId: this.rol === 'chofer' ? this.id : null
    };
};

schema.statics.registrar = async function ({ _id, rol, demo, ...perfil }, username, password) {
    const cuenta = new this({ _id, rol, demo });
    if (username || password) {
        if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' ||
            (!demo && password.length < 8) || Buffer.byteLength(password) > 72) {
            throw Object.assign(Error('Ingresa usuario y contraseña de 8 a 72 bytes.'), { status: 400 });
        }
        cuenta.username = username;
        cuenta.contrasena = await bcrypt.hash(password, 10);
    }
    // MongoDB local funciona sin replica set. Deshacer la ficha si falla el acceso.
    const ficha = await perfiles[rol].create({ ...perfil, usuarioId: _id });
    try {
        return await cuenta.save();
    } catch (err) {
        await ficha.deleteOne();
        throw err;
    }
};

schema.statics.eliminarConPerfil = async function (id, rol) {
    const ficha = await perfiles[rol].findOneAndDelete({ usuarioId: id }).lean();
    try {
        await this.deleteOne({ _id: id, rol });
    } catch (err) {
        if (ficha) await perfiles[rol].create(ficha);
        throw err;
    }
};

module.exports = mongoose.model('Usuario', schema);
