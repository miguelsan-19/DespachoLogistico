// Simulador de flota - Fase 1 (Primer Parcial)
// Subsistema INDEPENDIENTE que emite coordenadas GPS falsas por un
// socket UDP crudo (no usa Socket.io) hacia el gateway del backend.
//
// Ahora soporta:
// 1. MODO ESTÁTICO: los vehículos se quedan quietos en su base hasta que se les asigne una tarea.
// 2. RUTAS DINÁMICAS (vía UDP): cuando un cliente selecciona un pedido, el servidor envía
//    por UDP un comando 'assign_route' a este simulador con los waypoints:
//    [ Posición inicial del auto -> Dónde está el pedido -> Origen / Entrega ].
//    El vehículo viaja hacia el pedido, se detiene para recogerlo y luego viaja al origen.

const dgram = require('dgram');

const client = dgram.createSocket('udp4');
const TARGET_HOST = process.env.GATEWAY_HOST || 'localhost';
const TARGET_PORT = process.env.GATEWAY_PORT || 41234;
const SIMULATOR_PORT = process.env.SIMULATOR_PORT || 41235;
const TICK_MS = 2000; // Cada 2 segundos se emite telemetría

// =====================================================================
// MODO ESTÁTICO / QUIETO:
// STATIC_MODE = true: Los vehículos sin ruta dinámica permanecen quietos
// =====================================================================
const STATIC_MODE = true;
const TODOS_EN_EL_MISMO_PUNTO = false;
const PUNTO_UNICO = { lat: -0.2295, lng: -78.5243 }; // Bodega Central

// Puntos fijos (base) de cada vehículo:
const fixedPositions = {
    V001: { lat: -0.2295, lng: -78.5243 }, // Quito centro
    V002: { lat: -0.1807, lng: -78.4678 }, // Norte de Quito
    V003: { lat: -0.3000, lng: -78.4600 }, // Sangolquí
};

// Rutas estáticas de respaldo (cuando STATIC_MODE es false y no hay ruta dinámica)
const fallbackRoutes = {
    V001: [
        { lat: -0.2295, lng: -78.5243 },
        { lat: -0.2500, lng: -78.5100 },
        { lat: -0.3000, lng: -78.4600 },
    ],
    V002: [
        { lat: -0.1807, lng: -78.4678 },
        { lat: -0.2100, lng: -78.4900 },
        { lat: -0.2295, lng: -78.5243 },
    ],
    V003: [
        { lat: -0.3000, lng: -78.4600 },
        { lat: -0.2700, lng: -78.4800 },
        { lat: -0.2295, lng: -78.5243 },
    ],
};

const fallbackState = {
    V001: { segment: 0, progress: 0 },
    V002: { segment: 0, progress: 0 },
    V003: { segment: 0, progress: 0 },
};

// =====================================================================
// RUTAS DINÁMICAS ASIGNADAS POR EL CLIENTE / BACKEND
const { inflateRawSync } = require('node:zlib');
const { prepareLeg, advance } = require('./movement');
const dynamicRoutes = {};

function lerp(a, b, t) {
    return a + (b - a) * t;
}

// ---------------------------------------------------------------------
// CANAL DE ENTRADA UDP: Recibe comandos de asignación de ruta dinámica
// desde el servidor backend (desacoplado y 100% sobre sockets UDP).
// ---------------------------------------------------------------------
client.on('message', (msg, rinfo) => {
    try {
        const data = JSON.parse(msg.toString());
        if (data.type === 'fleet_info' && Array.isArray(data.flota)) {
            const ids = new Set();
            for (const [id, lat, lng] of data.flota) {
                if (!/^V\d+$/.test(id) || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
                ids.add(id);
                // No reiniciar la posición de las unidades ya presentes.
                fixedPositions[id] ??= { lat, lng };
            }
            for (const id of Object.keys(fixedPositions)) {
                if (!ids.has(id) && !dynamicRoutes[id]) delete fixedPositions[id];
            }
        } else if (data.type === 'assign_route') {
            const { vehicleId, envioId, geometry } = data;
            if (!Object.hasOwn(fixedPositions, vehicleId)) return;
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
            const { vehicleId } = data;
            if (vehicleId && dynamicRoutes[vehicleId]) {
                delete dynamicRoutes[vehicleId];
                console.log(`[UDP in] Ruta dinámica cancelada para ${vehicleId}`);
            }
        } else if (data.type === 'add_vehicle') {
            const { vehicleId, lat, lng } = data;
            if (vehicleId) {
                fixedPositions[vehicleId] = { lat: Number(lat) || PUNTO_UNICO.lat, lng: Number(lng) || PUNTO_UNICO.lng };
                console.log(`[UDP in] Vehículo nuevo registrado en el simulador: ${vehicleId}`);
            }
        } else if (data.type === 'remove_vehicle') {
            const { vehicleId } = data;
            if (vehicleId) {
                delete fixedPositions[vehicleId];
                delete dynamicRoutes[vehicleId];
                delete fallbackState[vehicleId];
                console.log(`[UDP in] Vehículo dado de baja en el simulador: ${vehicleId}`);
            }
        }
    } catch (err) {
        console.warn('[UDP in] Error procesando comando del backend:', err.message);
    }
});

// Vincular socket para escuchar en SIMULATOR_PORT
client.bind(SIMULATOR_PORT, () => {
    const sincronizar = () => client.send(Buffer.from('{"type":"sync_fleet"}'), TARGET_PORT, TARGET_HOST);
    sincronizar();
    setInterval(sincronizar, 15000);
    console.log(`[UDP in] Simulador de flota escuchando comandos en el puerto ${SIMULATOR_PORT}`);
});

function calculateNextVehicleState(vehicleId) {
    // Caso 1: El vehículo tiene una ruta dinámica activa
    if (dynamicRoutes[vehicleId]) {
        return advance(dynamicRoutes[vehicleId], TICK_MS);
    }

    // Caso 2: Sin ruta dinámica y en MODO ESTÁTICO
    if (STATIC_MODE) {
        const pos = TODOS_EN_EL_MISMO_PUNTO
            ? PUNTO_UNICO
            : (fixedPositions[vehicleId] || PUNTO_UNICO);
        return {
            lat: pos.lat,
            lng: pos.lng,
            speed: 0,
            status: 'detenido',
            envioId: null
        };
    }

    // Caso 3: Sin ruta dinámica y STATIC_MODE = false (recorrido cíclico de respaldo)
    const route = fallbackRoutes[vehicleId] || fallbackRoutes.V001;
    const s = fallbackState[vehicleId] || fallbackState.V001;
    const from = route[s.segment];
    const to = route[s.segment + 1] || route[s.segment];

    const lat = lerp(from.lat, to.lat, s.progress);
    const lng = lerp(from.lng, to.lng, s.progress);

    s.progress += 0.08;
    if (s.progress >= 1) {
        s.progress = 0;
        s.segment = (s.segment + 1) % (route.length - 1);
    }

    return {
        lat,
        lng,
        speed: 45,
        status: 'en_ruta',
        envioId: null
    };
}

function tick() {
    const vehicleIds = Object.keys(fixedPositions);

    vehicleIds.forEach((vehicleId) => {
        const state = calculateNextVehicleState(vehicleId);

        // Guardar última posición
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

        const message = Buffer.from(JSON.stringify(payload));
        client.send(message, TARGET_PORT, TARGET_HOST, (err) => {
            if (err) console.error(`Error enviando telemetria de ${vehicleId}:`, err);
        });

        const extraInfo = payload.envioId ? ` [Envio ${payload.envioId}]` : '';
        console.log(`[UDP out] ${vehicleId} -> lat:${payload.lat} lng:${payload.lng} speed:${payload.speed}km/h status:${payload.status}${extraInfo}`);
    });
}

console.log(`Simulador de flota emitiendo por UDP hacia ${TARGET_HOST}:${TARGET_PORT} cada ${TICK_MS}ms`);
console.log(`Modo estático (quietos en base): ${STATIC_MODE ? 'ACTIVO' : 'INACTIVO'}`);
console.log(`Vehículos registrados: ${Object.keys(fixedPositions).join(', ')}`);

setInterval(tick, TICK_MS);
