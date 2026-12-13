const mongoose = require('mongoose');

function modelo(nombre, coleccion, campos) {
    const esquema = new mongoose.Schema({
        id: { type: String, required: true, unique: true }, ...campos
    }, { collection: coleccion, versionKey: false, id: false });
    return mongoose.model(nombre, esquema);
}

const Vehiculo = modelo('Vehiculo', 'vehiculos', {
    placa: { type: String, required: true, uppercase: true, trim: true, unique: true },
    marca: String, modelo: String, tipo: String, capacidadKg: { type: Number, min: 0 },
    baseLat: { type: Number, min: -90, max: 90 }, baseLng: { type: Number, min: -180, max: 180 }
});

const Ruta = modelo('Ruta', 'rutas', {
    nombre: String, origen: String, destino: String, vehicleId: String, choferId: String, estado: String
});

const Incidencia = modelo('Incidencia', 'incidencias', {
    choferId: String, choferNombre: String, vehicleId: String, envioId: String,
    tipo: String, prioridad: String, descripcion: String, ubicacion: { lat: Number, lng: Number },
    estado: { type: String, enum: ['abierta', 'en_revision', 'resuelta'] },
    respuesta: String, timestamp: Number, respondidaEn: Number
});

const Notificacion = modelo('Notificacion', 'notificaciones', {
    para: { type: String, required: true, index: true }, tipo: String, nivel: String,
    titulo: String, mensaje: String, data: mongoose.Schema.Types.Mixed,
    leida: { type: Boolean, default: false }, timestamp: Number
});

module.exports = { Vehiculo, Ruta, Incidencia, Notificacion };
