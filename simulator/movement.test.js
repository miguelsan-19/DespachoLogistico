const test = require('node:test');
const assert = require('node:assert/strict');
const { inflateRawSync } = require('node:zlib');
const { streetRoute, routeCommand } = require('../backend/routing');
const { prepareLeg, advance } = require('./movement');

test('Ruta con esquina, recogida y entrega por UDP', async t => {
    const legs = [[[0,0],[0,0.001],[0.001,0.001]], [[0.001,0.001],[0.001,0]]];
    t.mock.method(global, 'fetch', async () => ({
        ok: true,
        json: async () => ({ code: 'Ok', routes: [{ legs: legs.map(points => ({
            steps: points.slice(1).map((_, i) => ({
                geometry: { coordinates: points.slice(i, i+2).map(([a,b]) => [b,a]) }
            }))
        })) }] })
    }));
    const result = await streetRoute([{lat:0,lng:0},{lat:0.001,lng:0.001},{lat:0.001,lng:0}]);
    const packet = JSON.parse(routeCommand('V001', 'E1', result));
    const decoded = JSON.parse(inflateRawSync(Buffer.from(packet.geometry, 'base64')));
    assert.deepEqual(decoded, legs);
    const route = { legs: decoded.map(prepareLeg), leg: 0, tick: 0, envioId: 'E1' };
    const samples = Array.from({length: 15}, () => advance(route, 2000));
    for (const p of samples.filter(p => p.leg === 0)) assert.ok(p.lat === 0 || p.lng === 0.001);
    for (const p of samples.slice(5)) {
        assert.equal(p.status, 'recogiendo_pedido');
        assert.equal(p.speed, 0);
        assert.equal(p.leg, 0);
    }
    route.recogidaConfirmada = true;
    samples.push(...Array.from({length: 6}, () => advance(route, 2000)));
    assert.equal(samples[15].status, 'hacia_origen');
    assert.equal(samples.at(-1).status, 'entregando_pedido');
    assert.equal(samples.at(-1).lng, 0);
});

test('Puntos coincidentes sin división por cero', () => {
    const leg = prepareLeg([[0,0]]);
    const route = {legs: [leg,leg], leg:0, tick:0, };
    for (let i=0; i<6; i++) assert.equal(advance(route, 2000).cursor, 0);
});
