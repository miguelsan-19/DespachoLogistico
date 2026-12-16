function prepareLeg(points) {
    const distances = [0];
    for (let i = 1; i < points.length; i++) {
        const [lat, lng] = points[i];
        const [a, b] = points[i - 1];
        const meters = 111195 * Math.hypot(lat - a, (lng - b) * Math.cos(lat * Math.PI / 180));
        distances.push(distances[i - 1] + meters);
    }
    const length = distances.at(-1);
    // Tiempo acelerado para la demostración.
    return { points, distances, ticks: Math.max(1, Math.min(30, Math.ceil(length / 50))) };
}

function advance(route, interval) {
    if (route.leg === 0 && route.recogidaConfirmada && route.tick >= route.legs[0].ticks) {
        route.leg = 1;
        route.tick = 0;
    }
    const { leg, envioId } = route;
    const { points, distances, ticks } = route.legs[leg];
    const length = distances.at(-1);
    if (route.tick >= ticks) {
        const [lat, lng] = points.at(-1);
        return { lat, lng, leg, envioId, cursor: points.length - 1, speed: 0,
            status: leg ? 'entregando_pedido' : 'recogiendo_pedido' };
    }
    const distance = length * route.tick++ / ticks;
    let i = 0;
    while (distances[i + 1] <= distance) i++;
    const fraction = (distance - distances[i]) / (distances[i + 1] - distances[i]) || 0;
    const end = points[i + 1] || points[i];
    const [lat, lng] = points[i].map((x, axis) => x + fraction * (end[axis] - x));
    return { lat, lng, leg, envioId, cursor: i + fraction,
        speed: Math.min(45, Math.round(length * 3600 / (ticks * interval))),
        status: leg ? 'hacia_origen' : 'hacia_pedido' };
}

module.exports = { prepareLeg, advance };
