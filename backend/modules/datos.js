// Carga inicial desde MongoDB.
const Envio = require('../models/Envio');
const { perfiles } = require('../models/Perfiles');
const { Vehiculo, Ruta, Incidencia } = require('../models/Operacion');
const { novedades, clientes, choferes, rutas, envios, siguiente } = require('./estado');
const { cargarVehiculo } = require('./flota');
const { sembrarFichas } = require('./demos');
const { cargarHistorial } = require('./notificaciones');

const bases = [
    { id: 'V001', placa: 'PBA-1234', marca: 'Chevrolet', modelo: 'NHR', tipo: 'Camioneta', capacidadKg: 1200, baseLat: -0.2295, baseLng: -78.5243 },
    { id: 'V002', placa: 'PCD-5678', marca: 'Hino', modelo: '300', tipo: 'Furgoneta', capacidadKg: 2500, baseLat: -0.1807, baseLng: -78.4678 },
    { id: 'V003', placa: 'PEF-9012', marca: 'Kia', modelo: 'K2700', tipo: 'Camión', capacidadKg: 3000, baseLat: -0.3000, baseLng: -78.4600 }
];

async function cargarDatos() {
    await Promise.all([Envio, Vehiculo, Ruta, Incidencia, ...Object.values(perfiles)].map(m => m.createIndexes()));
    const flotaInicial = !await Vehiculo.exists({}) &&
        (!await perfiles.chofer.exists({ demo: true }) || await perfiles.chofer.exists({ vehicleId: { $type: 'string' } }));
    if (flotaInicial) await Vehiculo.insertMany(bases);
    for (const ficha of await Vehiculo.find({}, '-_id').lean()) {
        cargarVehiculo(ficha);
        if (/^V\d+$/.test(ficha.id)) siguiente.vehiculo = Math.max(siguiente.vehiculo, Number(ficha.id.slice(1)) + 1);
    }
    await sembrarFichas();
    const filtro = process.env.DEMO === 'true' ? {} : { demo: { $ne: true } };
    for (const [rol, lista] of [['cliente', clientes], ['chofer', choferes]]) {
        const fichas = await perfiles[rol].find(filtro, '-_id').lean();
        for (const { usuarioId, demo, ...perfil } of fichas) lista[usuarioId] = { id: usuarioId, ...perfil };
    }
    for (const ruta of await Ruta.find({}, '-_id').lean()) {
        rutas[ruta.id] = ruta;
        if (/^R\d+$/.test(ruta.id)) siguiente.ruta = Math.max(siguiente.ruta, Number(ruta.id.slice(1)) + 1);
    }
    for (const n of await Incidencia.find({}, '-_id').sort({ timestamp: 1 }).lean()) novedades.push(n);
    await cargarHistorial();
    // Tras un reinicio se puede volver a despachar un viaje interrumpido.
    await Envio.updateMany({ estado: { $in: ['calculando','hacia_pedido','recogiendo_pedido','hacia_origen','entregando_pedido'] } },
        { $set: { estado: 'pendiente', vehicleId: null }, $unset: { legs: 1, waypoints: 1 } });
    for (const e of await Envio.find({}, '-_id').lean()) envios[e.id] = e;
}

module.exports = { cargarDatos };
