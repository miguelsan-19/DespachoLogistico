const { deflateRawSync } = require('node:zlib');

async function streetRoute(waypoints) {
    const coords = waypoints.map(({lat, lng}) => {
        if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw Error('Coordenadas inválidas');
        return [lng, lat].join(',');
    });
    const host = process.env.OSRM_URL || 'https://router.project-osrm.org';
    const response = await fetch(host + '/route/v1/driving/' + coords.join(';') +
        '?steps=true&overview=false&geometries=geojson&radiuses=500;500;500', {
        signal: AbortSignal.timeout(10000),
        headers: { 'User-Agent': 'DespachoLogistico/1.0' }
    });
    if (!response.ok) throw Error('OSRM HTTP ' + response.status);
    const data = await response.json();
    const legs = data.routes?.[0]?.legs;
    if (data.code !== 'Ok' || legs?.length !== 2) throw Error('Sin ruta vial');

    // Conservar el límite de recogida incluso si la ruta vuelve por la misma calle.
    return legs.map(leg => {
        const points = [];
        for (const step of leg.steps) {
            for (const [lng, lat] of step.geometry.coordinates) {
                if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw Error('Geometría inválida');
                const prev = points.at(-1);
                if (!prev || prev[0] !== lat || prev[1] !== lng) points.push([lat, lng]);
            }
        }
        if (!points.length) throw Error('Tramo vacío');
        return points;
    });
}

function routeCommand(vehicleId, envioId, legs) {
    const geometry = deflateRawSync(JSON.stringify(legs)).toString('base64');
    const packet = Buffer.from(JSON.stringify({ type: 'assign_route', vehicleId, envioId, geometry }));
    if (packet.length > 65507) throw Error('Ruta demasiado larga para UDP');
    return packet;
}

module.exports = { streetRoute, routeCommand };
