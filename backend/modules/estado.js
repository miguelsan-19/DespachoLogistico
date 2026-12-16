// Estado en memoria compartido entre los módulos.
const vehicles = {}; // telemetría en vivo: vehicleId -> { lat, lng, speed, status, envioId, lastUpdate }

// Información administrable del vehículo (ficha técnica, no telemetría)
const vehiculosInfo = {}; // vehicleId -> { id, placa, marca, modelo, tipo, capacidadKg, baseLat, baseLng }
const novedades = []; // Lista de novedades/incidencias reportadas por choferes

const clientes = {};
const choferes = {};

const rutas = {};          // rutaId -> { id, nombre, origen, destino, vehicleId, choferId, estado }
const envios = {};         // envioId -> { id, clienteId, descripcion, origen, destino, origenCoords, pedidoCoords, vehicleId, estado }
const lockedVehicles = {}; // vehicleId -> { vehicleId, clienteId, socketId, lockedAt }
const lockTimeouts = {};   // vehicleId -> timeoutId (temporizador de 15 segundos para confirmar pedido)
const activeDynamicRoutes = {}; // vehicleId -> { vehicleId, envioId, waypoints, status }
const vehicleAssignments = {}; // Permanecen ocupados hasta que el administrador los libere.

// Estado visible de cada vehículo
const vehicleStatuses = {};

const notificaciones = []; // historial completo: { id, para: 'rol:admin'|'cliente:C1'|'chofer:CH1', tipo, nivel, titulo, mensaje, data, leida, timestamp }
// Próximo número para los identificadores V### y R#.
const siguiente = { vehiculo: 4, ruta: 1 };

module.exports = {
    vehicles, vehiculosInfo, novedades, clientes, choferes, rutas, envios, lockedVehicles,
    lockTimeouts, activeDynamicRoutes, vehicleAssignments, vehicleStatuses, notificaciones, siguiente
};
