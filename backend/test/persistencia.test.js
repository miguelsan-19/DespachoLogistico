const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createSocket } = require('node:dgram');
const mongoose = require('mongoose');
const { io } = require('socket.io-client');
const bcrypt = require('bcryptjs');

test('Migración, escritura y recarga de la operación en dos arranques', { timeout: 60000 }, async t => {
    const uri = 'mongodb://127.0.0.1:27017/prueba_perfiles_' + randomUUID().replaceAll('-', '');
    const db = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 3000 }).asPromise();
    const udp = createSocket('udp4');
    udp.bind(0, '127.0.0.1');
    await once(udp, 'listening');
    const jwtSecret = randomUUID();
    let server;
    let url;
    async function detener() {
        if (server && server.exitCode === null && !server.killed) {
            const fin = once(server, 'exit');
            server.kill();
            await fin;
        }
    }
    t.after(async () => {
        await detener();
        udp.close();
        await db.dropDatabase();
        await db.close();
    });
    async function iniciar() {
        server = spawn(process.execPath, [require.resolve('../server')], {
            env: { ...process.env, DEMO: 'true', SIMULADOR: 'false', PORT: '0', MONGO_URI: uri, GATEWAY_PORT: '0',
                JWT_SECRET: jwtSecret, SIMULATOR_PORT: String(udp.address().port), SIMULATOR_HOST: '127.0.0.1' },
            windowsHide: true
        });
        server.stderr.on('data', b => console.error(b.toString()));
        const [linea] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(15000) });
        url = 'http://127.0.0.1:' + linea.toString().match(/localhost:(\d+)/)[1];
    }
    async function entrar(username, password) {
        const res = await fetch(url + '/api/auth/login', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password })
        });
        assert.equal(res.status, 200);
        const { token } = await res.json();
        const s = io(url, { auth: { token }, reconnection: false, transports: ['websocket'] });
        t.after(() => s.close());
        const [estado] = await once(s, 'init', { signal: AbortSignal.timeout(4000) });
        return { estado, llamar: (evento, datos = {}) => s.timeout(4000).emitWithAck(evento, datos) };
    }

    const contrasena = await bcrypt.hash('clave-anterior', 4);
    // Base anterior a la separación: el nombre estaba solo en la ficha.
    await db.collection('usuarios').insertOne({ _id: 'C42', username: 'anterior', contrasena, rol: 'cliente', version: 0 });
    await db.collection('clientes').insertOne({ usuarioId: 'C42', nombre: 'Cuenta anterior', empresa: 'Prueba' });
    await iniciar();
    const cliente = await entrar('anterior','clave-anterior');
    assert.equal(cliente.estado.usuario.nombre, 'Cuenta anterior');
    const admin = await entrar('admin','admin123');
    const chofer = await entrar('carlos','1234');
    // Datos inválidos: se rechazan con un mensaje claro.
    assert.match((await admin.llamar('vehiculo:crear', { placa: 'PQR123' })).error, /placa/);
    assert.match((await admin.llamar('vehiculo:crear', { placa: 'PQR-123', marca: 'Kia', modelo: 'K', tipo: 'Avión', capacidadKg: 900 })).error, /tipo/);
    const { vehiculo } = await admin.llamar('vehiculo:crear', { placa: 'pqr-123', marca: 'Kia', modelo: 'K2700', tipo: 'Moto', capacidadKg: 900 });
    assert.equal(vehiculo.placa, 'PQR-123');
    assert.ok(vehiculo);
    await admin.llamar('vehiculo:editar', { id: vehiculo.id, marca: 'Prueba' });
    const { chofer: alta } = await admin.llamar('chofer:crear', {
        nombre: 'Moto', cedula: '1700000001', username: 'moto', password: 'prueba001', vehicleId: vehiculo.id, licencia: 'A'
    });
    assert.match((await admin.llamar('chofer:crear', { nombre: 'Otro', cedula: '1700000002', licencia: 'B' })).error, /cédula/i);
    assert.ok(alta);
    await admin.llamar('cliente:editar', { id: 'C42', empresa: 'Nueva' });
    assert.match((await admin.llamar('ruta:crear', { nombre: 'Sur', origen: 'Quito', destino: 'quito' })).error, /distintos/);
    const { ruta } = await admin.llamar('ruta:crear', { nombre: 'Norte', origen: 'Bodega', destino: 'Carcelén', vehicleId: vehiculo.id, choferId: alta.id });
    assert.equal((await admin.llamar('ruta:editar', { id: ruta.id, estado: 'en_curso' })).ruta.estado, 'en_curso');
    assert.match((await admin.llamar('ruta:eliminar', { id: ruta.id })).error, /en curso/);
    const { novedad } = await chofer.llamar('novedad:reportar', { tipo: 'trafico', descripcion: 'Desvío' });
    await admin.llamar('incidencia:responder', { id: novedad.id, respuesta: 'Recibido' });
    const aviso = await db.collection('notificaciones').findOne({ para: 'rol:admin' });
    await cliente.llamar('notificacion:leer', { id: aviso.id });
    assert.equal((await db.collection('notificaciones').findOne({ id: aviso.id })).leida, false);
    await admin.llamar('notificaciones:leer_todas');
    await detener();
    await iniciar();
    const nuevo = await entrar('admin','admin123');
    const estado = nuevo.estado;
    assert.equal(estado.clientes.C42.empresa, 'Nueva');
    assert.equal(estado.vehiculosInfo[vehiculo.id].marca, 'Prueba');
    assert.equal(estado.choferes[alta.id].licencia, 'A');
    assert.equal(estado.rutas[ruta.id].nombre, 'Norte');
    assert.equal(estado.novedades[0].respuesta, 'Recibido');
    assert.equal(estado.notificaciones[0].leida, true);
    assert.equal((await entrar('moto','prueba001')).estado.usuario.choferId, alta.id);
    assert.equal((await db.collection('usuarios').findOne({ _id: 'C42' })).nombre, 'Cuenta anterior');
    assert.equal(await db.collection('clientes').countDocuments({ usuarioId: 'C42' }), 1);
    const anterior = await db.collection('usuarios').findOne({ _id: 'C42' });
    assert.equal(anterior.contrasena, contrasena);
    assert.equal(anterior.empresa, undefined);
    await nuevo.llamar('chofer:eliminar', { id: alta.id });
    assert.equal(await db.collection('choferes').countDocuments({ usuarioId: alta.id }), 0);
    assert.equal(await db.collection('usuarios').countDocuments({ _id: alta.id }), 0);
});
