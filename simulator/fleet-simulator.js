// Simulador de flota
// Subsistema INDEPENDIENTE que emite coordenadas GPS falsas por un
// socket UDP crudo (no usa Socket.io) hacia el gateway del backend.
//
// Los vehículos esperan detenidos en su base hasta que el servidor envía por UDP
// un comando 'assign_route' con la ruta por calles:
// [ posición del vehículo -> punto de recogida -> destino ].
// El vehículo se detiene en la recogida hasta que el chofer confirma con una foto.

const dgram = require('dgram');
const { inflateRawSync } = require('node:zlib');
const { prepareLeg, advance } = require('./movement');

const client = dgram.createSocket('udp4');
// Si lo arrancó el backend, termina cuando este se cierra.
if (process.send) process.on('disconnect', () => process.exit(0));
const TARGET_HOST = process.env.GATEWAY_HOST || 'localhost';
const TARGET_PORT = Number(process.env.GATEWAY_PORT || 41234);
const SIMULATOR_PORT = Number(process.env.SIMULATOR_PORT || 41235);
const TICK_MS = 2000; // Cada 2 segundos se emite telemetría
const BODEGA = { lat: -0.2295, lng: -78.5243 }; // Posición por defecto

// Posición actual de cada vehículo (se sincroniza con el backend).
const fixedPositions = {
    V001: { lat: -0.2295, lng: -78.5243 }, // Quito centro
    V002: { lat: -0.1807, lng: -78.4678 }, // Norte de Quito
    V003: { lat: -0.3000, lng: -78.4600 }, // Sangolquí
};

// Rutas dinámicas asignadas por el backend: vehicleId -> estado del recorrido
const dynamicRoutes = {};

const coordenadaValida = (lat, lng) =>
    Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

// ---------------------------------------------------------------------
// CANAL DE ENTRADA UDP: comandos del backend
// ---------------------------------------------------------------------
client.on('message', (msg) => {
    try {
        const data = JSON.parse(msg.toString());
        if (data.type === 'fleet_info' && Array.isArray(data.flota)) {
            const ids = new Set();
            for (const [id, lat, lng] of data.flota) {
                if (!/^V\d+$/.test(id) || !coordenadaValida(lat, lng)) continue;
                ids.add(id);
                // No reiniciar la posición de las unidades ya presentes.
                fixedPositions[id] ??= { lat, lng };
            }
            for (const id of Object.keys(fixedPositions)) {
                if (!ids.has(id) && !dynamicRoutes[id]) delete fixedPositions[id];
            }
        } else if (data.type === 'assign_route') {
            const { vehicleId, envioId, geometry } = data;
            if (!Object.hasOwn(fixedPositions, vehicleId) || typeof geometry !== 'string') return;
            const legs = JSON.parse(inflateRawSync(Buffer.from(geometry, 'base64'),
                { maxOutputLength: 1024 * 1024 }).toString()).map(prepareLeg);
            dynamicRoutes[vehicleId] = { envioId, legs, leg: 0, tick: 0, recogidaConfirmada: false };
            console.log('[UDP] Ruta recibida', vehicleId, envioId);
        } else if (data.type === 'pickup_confirmed') {
            const ruta = dynamicRoutes[data.vehicleId];
            if (ruta && ruta.envioId === data.envioId && ruta.tick >= ruta.legs[0].ticks) {
                ruta.recogidaConfirmada = true;
            }
        } else if (data.type === 'cancel_route') {
            if (dynamicRoutes[data.vehicleId]) {
                delete dynamicRoutes[data.vehicleId];
                console.log(`[UDP in] Ruta dinámica cancelada para ${data.vehicleId}`);
            }
        } else if (data.type === 'add_vehicle') {
            const { vehicleId, lat, lng } = data;
            if (/^V\d+$/.test(vehicleId || '')) {
                fixedPositions[vehicleId] = coordenadaValida(lat, lng) ? { lat, lng } : { ...BODEGA };
                console.log(`[UDP in] Vehículo nuevo registrado en el simulador: ${vehicleId}`);
            }
        } else if (data.type === 'remove_vehicle') {
            const { vehicleId } = data;
            if (vehicleId) {
                delete fixedPositions[vehicleId];
                delete dynamicRoutes[vehicleId];
                console.log(`[UDP in] Vehículo dado de baja en el simulador: ${vehicleId}`);
            }
        }
    } catch (err) {
        console.warn('[UDP in] Error procesando comando del backend:', err.message);
    }
});

client.bind(SIMULATOR_PORT, () => {
    const sincronizar = () => client.send(Buffer.from('{"type":"sync_fleet"}'), TARGET_PORT, TARGET_HOST);
    sincronizar();
    setInterval(sincronizar, 15000);
    console.log(`[UDP in] Simulador de flota escuchando comandos en el puerto ${SIMULATOR_PORT}`);
});

function calculateNextVehicleState(vehicleId) {
    if (dynamicRoutes[vehicleId]) return advance(dynamicRoutes[vehicleId], TICK_MS);
    // Sin ruta: el vehículo permanece detenido en su última posición.
    const pos = fixedPositions[vehicleId] || BODEGA;
    return { lat: pos.lat, lng: pos.lng, speed: 0, status: 'detenido', envioId: null };
}

function tick() {
    for (const vehicleId of Object.keys(fixedPositions)) {
        const state = calculateNextVehicleState(vehicleId);
        fixedPositions[vehicleId] = { lat: state.lat, lng: state.lng };

        const payload = {
            vehicleId,
            lat: Number(state.lat.toFixed(6)),
            lng: Number(state.lng.toFixed(6)),
            leg: state.leg,
            cursor: state.cursor,
            speed: state.speed,
            status: state.status,
            envioId: state.envioId,
            timestamp: Date.now(),
        };

        client.send(Buffer.from(JSON.stringify(payload)), TARGET_PORT, TARGET_HOST, (err) => {
            if (err) console.error(`Error enviando telemetría de ${vehicleId}:`, err);
        });

        const extraInfo = payload.envioId ? ` [Envío ${payload.envioId}]` : '';
        console.log(`[UDP out] ${vehicleId} -> lat:${payload.lat} lng:${payload.lng} speed:${payload.speed}km/h status:${payload.status}${extraInfo}`);
    }
}

console.log(`Simulador de flota emitiendo por UDP hacia ${TARGET_HOST}:${TARGET_PORT} cada ${TICK_MS}ms`);
console.log(`Vehículos registrados: ${Object.keys(fixedPositions).join(', ')}`);

setInterval(tick, TICK_MS);
