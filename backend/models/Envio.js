const mongoose = require('mongoose');
const punto = new mongoose.Schema({
    lat: { type: Number, min: -90, max: 90, required: true },
    lng: { type: Number, min: -180, max: 180, required: true },
    label: String
}, { _id: false });

module.exports = mongoose.model('Envio', new mongoose.Schema({
    id: { type: String, unique: true, required: true },
    clienteId: { type: String, required: true, index: true },
    descripcion: { type: String, required: true, trim: true, maxlength: 500 },
    pesoKg: { type: Number, min: 0 },
    origen: String, destino: String,
    origenCoords: punto, pedidoCoords: punto,
    vehicleId: String, preferredVehicleId: String, estado: String, creadoEn: Number,
    fotoRecogida: { type: Buffer, select: false },
    recogidoEn: Number, recogidoPor: String,
    waypoints: [punto], legs: [[[Number]]]
}, { id: false, versionKey: false, minimize: false }));
