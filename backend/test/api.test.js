const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { createSocket } = require('node:dgram');
const { io } = require('socket.io-client');
const mongoose = require('mongoose');

test('API, MongoDB, sesiones de los tres roles y despacho por UDP', { timeout: 35000 }, async t => {
    const db = 'prueba_despacho_' + randomUUID().replaceAll('-', '');
    const uri = 'mongodb://127.0.0.1:27017/' + db;
    const con = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 3000 }).asPromise();
    t.after(async () => {
        await con.dropDatabase();
        await con.close();
    });
    const osrm = createServer((req, res) => {
        const tramos = [[[-78.52,-0.22],[-78.51,-0.22],[-78.51,-0.21]], [[-78.51,-0.21],[-78.5,-0.21]]];
        const legs = tramos.map(coordinates => ({ steps: [{ geometry: { coordinates } }] }));
        res.end(JSON.stringify({ code: 'Ok', routes: [{ legs }] }));
    });
    osrm.listen(0, '127.0.0.1');
    await once(osrm, 'listening');
    const udp = createSocket('udp4');
    udp.bind(0, '127.0.0.1');
    await once(udp, 'listening');
    t.after(() => { osrm.close(); udp.close(); });
    const server = spawn(process.execPath, [require.resolve('../server')], {
        env: { ...process.env, MONGO_URI: uri, DEMO: 'true', SIMULADOR: 'false', PORT: '0', GATEWAY_PORT: '0',
            SIMULATOR_HOST: '127.0.0.1', SIMULATOR_PORT: String(udp.address().port),
            JWT_SECRET: randomUUID(), OSRM_URL: 'http://127.0.0.1:' + osrm.address().port },
        windowsHide: true
    });
    t.after(() => server.kill());
    let salida = '';
    server.stdout.on('data', chunk => { salida += chunk; });
    server.stderr.on('data', chunk => { salida += chunk; });
    async function esperar(regex) {
        for (let i = 0; i < 150; i++) {
            if (regex.test(salida)) return salida.match(regex)[1];
            if (server.exitCode != null) break;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error('No se recibió la respuesta del servidor. ' + salida.slice(0, 250));
    }
    const url = 'http://127.0.0.1:' + await esperar(/localhost:(\d+)/);
    async function api(method, path, status, body, token) {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        const res = await fetch(url + '/api/' + path, { method, headers, body: JSON.stringify(body) });
        const data = res.status === 204 ? null : await res.json();
        assert.equal(res.status, status, path + ' ' + (data?.error || ''));
        return data;
    }
    const login = async (correo, contrasena) => (await api('POST', 'auth/login', 200, { correo, contrasena })).token;
    const conectar = async token => {
        const s = io(url, { auth: { token }, reconnection: false, transports: ['websocket'] });
        t.after(() => s.close());
        return [s, (await once(s, 'init', { signal: AbortSignal.timeout(4000) }))[0]];
    };
    const datos = { nombre: 'Prueba Uno', correo: 'prueba@example.com', contrasena: 'clave12345', rol: 'admin' };
    await api('GET', 'envios', 401);
    // Validación del registro: correo, nombre y contraseña con letras y números.
    await api('POST', 'auth/register', 400, { ...datos, correo: 'sin-arroba' });
    await api('POST', 'auth/register', 400, { ...datos, nombre: 'X1<script>' });
    await api('POST', 'auth/register', 400, { ...datos, contrasena: 'solotexto' });
    const alta = await api('POST', 'auth/register', 201, datos);
    assert.equal(alta.usuario.rol, 'cliente');
    await api('POST', 'auth/register', 409, datos);
    await api('POST', 'auth/login', 401, { ...datos, contrasena: 'mal' });
    const token = await login(datos.correo, datos.contrasena);
    const juan = await login('juan', '1234');
    const admin = await login('admin', 'admin123');
    const chofer = await login('carlos', '1234');
    await api('GET', 'envios', 403, undefined, chofer);
    // Dashboard de logs: solo el administrador, con resumen por nivel, por hora y registros.
    await api('GET', 'logs', 403, undefined, chofer);
    await api('GET', 'logs?dia=ayer', 400, undefined, admin);
    const logs = await api('GET', 'logs?nivel=WARN', 200, undefined, admin);
    assert.equal(logs.porHora.length, 24);
    assert.ok(logs.registros.every(r => r.nivel === 'WARN'));
    const pedido = { origen: 'Casa', destino: 'Tienda', descripcion: 'Libros', clienteId: 'C1' };
    await api('POST', 'envios', 400, { ...pedido, descripcion: 'ab' }, token);
    await api('POST', 'envios', 400, { ...pedido, pesoKg: -5 }, token);
    await api('POST', 'envios', 400, { ...pedido, origenCoords: { lat: 200, lng: 0 } }, token);
    const envio = await api('POST', 'envios', 201, pedido, token);
    assert.equal(envio.clienteId, alta.usuario.clienteId);
    const item = 'envios/' + envio.id;
    for (const method of ['GET','PUT','DELETE']) await api(method, item, 404, method === 'PUT' ? pedido : undefined, juan);
    const [cliente, estado] = await conectar(juan);
    assert.equal(estado.envios[envio.id], undefined);
    const [panel, inicial] = await conectar(admin);
    assert.ok(inicial.envios[envio.id]);
    const [conductor] = await conectar(chofer);
    await api('PUT', item, 200, { descripcion: 'Caja' }, token);
    assert.equal((await api('GET', item, 200, undefined, token)).descripcion, 'Caja');
    await api('DELETE', item, 204, undefined, token);
    assert.deepEqual(await api('GET','envios',200,undefined,token), []);
    const siguiente = (emisor, evento) => once(emisor, evento, { signal: AbortSignal.timeout(5000) });
    const borrador = await api('POST', 'envios', 201, {
        ...pedido, vehicleId: null, preferredVehicleId: 'V002',
        origenCoords: { lat:-0.21,lng:-78.5 }, pedidoCoords: { lat:-0.21,lng:-78.51 }
    }, juan);
    const rutaBorrador = 'envios/' + borrador.id;
    assert.equal(borrador.estado, 'pendiente');
    assert.equal(borrador.vehicleId, null);
    assert.equal((await api('GET', rutaBorrador, 200, undefined, juan)).preferredVehicleId, 'V002');
    await api('PUT', rutaBorrador, 400, { preferredVehicleId: 'V999' }, juan);
    await api('PUT', rutaBorrador, 200, { preferredVehicleId: 'V003' }, juan);
    assert.equal((await api('GET', rutaBorrador, 200, undefined, juan)).preferredVehicleId, 'V003');
    const reserva = siguiente(cliente, 'vehiculo:bloqueado');
    cliente.emit('vehiculo:bloquear', { vehicleId: 'V003' });
    await reserva;
    const rechazo = siguiente(cliente, 'operacion:rechazada');
    cliente.emit('envio:seleccionar', { envioId: borrador.id });
    assert.match((await rechazo)[0].message, /V003/);
    assert.equal((await api('GET', rutaBorrador, 200, undefined, juan)).estado, 'pendiente');
    const envioPreferido = siguiente(udp, 'message');
    cliente.emit('vehiculo:desbloquear', { vehicleId: 'V003' });
    cliente.emit('envio:seleccionar', { envioId: borrador.id });
    const [paquete] = await envioPreferido;
    assert.equal(JSON.parse(paquete).vehicleId, 'V003');
    assert.equal(JSON.parse(paquete).envioId, borrador.id);
    const lock = siguiente(cliente, 'vehiculo:bloqueado');
    cliente.emit('vehiculo:bloquear', { vehicleId: 'V001' });
    await lock;
    const rutas = [cliente,panel,conductor].map(s => siguiente(s, 'ruta:dinamica'));
    const comando = siguiente(udp, 'message');
    const viaje = await api('POST', 'envios', 201, { ...pedido, vehicleId: 'V001', socketId: cliente.id,
        origenCoords: { lat:-0.21,lng:-78.5 }, pedidoCoords: { lat:-0.21,lng:-78.51 } }, juan);
    const [packet, origen] = await comando;
    assert.equal(JSON.parse(packet).envioId, viaje.id);
    for (const ruta of await Promise.all(rutas)) assert.equal(ruta[0].legs[0].length, 3);
    await api('DELETE','envios/' + viaje.id,409,undefined,juan);
    const muestra = status => udp.send(JSON.stringify({
        vehicleId:'V001', lat:-0.21, lng:-78.51, envioId:viaje.id, status
    }), origen.port, origen.address);
    const recoger = (socket, foto) => socket.timeout(5000).emitWithAck('envio:recoger', { envioId: viaje.id, foto });
    const foto = require('jpeg-js').encode({ width: 120, height: 120, data: Buffer.alloc(120 * 120 * 4) }).data;
    assert.equal((await recoger(conductor, foto)).ok, false);
    const llegada = siguiente(cliente, 'notificacion');
    muestra('recogiendo_pedido');
    muestra('recogiendo_pedido');
    assert.match((await llegada)[0].mensaje, /^Carlos/);
    muestra('hacia_origen');
    muestra('entregando_pedido');
    assert.equal((await recoger(cliente, foto)).ok, false);
    assert.equal((await recoger(conductor, Buffer.from('sin foto'))).ok, false);
    assert.equal((await api('GET','envios/' + viaje.id,200,undefined,juan)).estado, 'recogiendo_pedido');
    const avisoSalida = siguiente(cliente, 'notificacion');
    const reanudar = siguiente(udp, 'message');
    assert.equal((await recoger(conductor, foto)).ok, true);
    assert.deepEqual(JSON.parse((await reanudar)[0]), {
        type: 'pickup_confirmed', vehicleId: 'V001', envioId: viaje.id
    });
    assert.match((await avisoSalida)[0].mensaje, /^Carlos ya retiró/);
    assert.equal((await recoger(conductor, foto)).ok, false);
    const registrado = await api('GET','envios/' + viaje.id,200,undefined,juan);
    assert.equal(registrado.estado, 'hacia_origen');
    assert.equal(registrado.fotoRecogida, undefined);
    assert.ok((await con.collection('envios').findOne({ id: viaje.id })).fotoRecogida);
    const entregar = (socket) => socket.timeout(5000).emitWithAck('envio:entregar', { envioId: viaje.id });
    // Antes de llegar al destino, o sin ser el chofer, no se puede entregar.
    assert.equal((await entregar(conductor)).ok, false);
    const llegadaDestino = siguiente(cliente, 'notificacion');
    muestra('entregando_pedido');
    assert.match((await llegadaDestino)[0].mensaje, /^Carlos llegó/);
    assert.equal((await api('GET','envios/' + viaje.id,200,undefined,juan)).estado, 'entregando_pedido');
    muestra('hacia_origen');
    assert.equal((await api('GET','envios/' + viaje.id,200,undefined,juan)).estado, 'entregando_pedido');
    assert.equal((await entregar(cliente)).ok, false);
    const libre = siguiente(cliente,'vehiculo:liberado');
    const avisoEntrega = siguiente(cliente, 'notificacion');
    assert.equal((await entregar(conductor)).ok, true);
    await libre;
    assert.match((await avisoEntrega)[0].titulo, /Entrega completada/);
    assert.equal((await entregar(conductor)).ok, false);
    assert.equal((await api('GET','envios/' + viaje.id,200,undefined,juan)).estado,'entregado');
    await api('POST', 'auth/recover', 200, { correo: datos.correo });
    const reset = { token: await esperar(/prueba@example.com ([a-f0-9]{40})/), contrasena: 'nuevaClave9' };
    await api('POST', 'auth/reset', 400, { ...reset, contrasena: 'corta1' });
    await api('POST', 'auth/reset', 200, reset);
    await api('POST', 'auth/reset', 400, reset);
    await api('GET','me',401,undefined,token);
    const nuevo = await login(datos.correo, reset.contrasena);
    await api('POST','logout',200,{},nuevo);
    await api('GET','me',401,undefined,nuevo);
});
