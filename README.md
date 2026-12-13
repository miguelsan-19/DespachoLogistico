# NAM · Centro de Despacho Logístico

El Laboratorio 3 se integra en el backend de DespachoLogistico. El recurso REST es el envío asociado a la cuenta del cliente. La carpeta de ejemplo de reservas de salas queda independiente y no hace falta ejecutarla.

## Cómo iniciar

Usa Node.js 22.13 o superior, npm y MongoDB local. Ejecuta estos comandos en PowerShell desde la raíz.

```powershell
cd backend
npm ci
if (!(Test-Path .env)) {
    node -e "const f=require('fs'); const key=require('crypto').randomBytes(48).toString('hex'); f.writeFileSync('.env',f.readFileSync('.env.example','utf8').replace('JWT_SECRET=','JWT_SECRET='+key),{flag:'wx'})"
}
```

El archivo local `backend/.env` está excluido de Git. Usa una sola definición de JWT_SECRET de al menos 32 caracteres. La base predeterminada es `despacho_logistico` en 127.0.0.1:27017. Si MongoDB ya está en ejecución, omite la primera terminal.

| Terminal | Desde la raíz |
|---|---|
| MongoDB | `cd backend; npm run mongo` |
| Backend | `cd backend; npm start` |
| Simulador | `node simulator/fleet-simulator.js` |

Abre [el portal](http://localhost:3000). Para comparar con otra versión que ya ocupa 3000, usa estas dos terminales en lugar de los comandos de backend y simulador anteriores y abre [el puerto 3001](http://localhost:3001).

```powershell
# Backend
$env:PORT='3001'
$env:GATEWAY_PORT='41236'
$env:SIMULATOR_PORT='41237'
node backend/server.js
```

```powershell
# Simulador
$env:GATEWAY_PORT='41236'
$env:SIMULATOR_PORT='41237'
node simulator/fleet-simulator.js
```

## Demostración

Con `DEMO=true` se habilitan cuentas locales de práctica. Usa perfiles de navegador distintos para ver los tres roles simultáneamente. Las pestañas de un mismo perfil comparten la cookie.

| Rol | Usuario | Contraseña |
|---|---|---|
| Administrador | admin | admin123 |
| Cliente | juan | 1234 |
| Chofer de V001 | carlos | 1234 |

1. Entra como cliente o crea una cuenta por correo. Las cuentas nuevas reciben el rol de cliente. El administrador puede crear choferes con usuario y contraseña.
2. Describe el paquete. Escribe cada dirección y pulsa Enter o cambia de campo. Revisa los dos pines antes de elegir el vehículo. También puedes marcarlos en el mapa o arrastrarlos.
3. Pulsa **Guardar sin despachar** para conservar el vehículo elegido como preferido (`preferredVehicleId`) sin bloquearlo. Puedes cambiarlo desde **Editar**. Al pulsar **Despachar** se verifica su disponibilidad. Si está ocupado, el envío queda pendiente. Si no elegiste vehículo, se asigna el primero libre con chofer.
4. Para escoger un vehículo específico, selecciónalo en el formulario y confirma **Crear envío y despachar ruta** en los siguientes 15 segundos.
5. Observa el mapa del cliente, el monitoreo del administrador y la jornada del conductor. Al entregar se libera el vehículo. Los pedidos en curso y entregados quedan protegidos contra edición y eliminación.

### Direcciones de recogida y entrega

El navegador consulta Photon para ubicar los nombres cerca de Quito y presenta un selector si hay varias coincidencias. Una dirección con coordenadas como `Chile, Quito (-0.2231, -78.5054)` se ubica directamente sin enviar el texto a Photon. Si falla la búsqueda, selecciona el punto con un clic en el mapa. Comprueba que aparezca **2 de 2 puntos**.

La pestaña conserva las direcciones por cliente al recargar. Al abrir otra pestaña sin borrador se recuperan los puntos del último envío guardado con coordenadas. **Borrar direcciones** limpia el formulario y los pines de esa pestaña sin modificar pedidos anteriores. Cada envío guarda tanto el texto como las coordenadas en MongoDB.

En **Olvidé mi contraseña** solicita un código. Para esta práctica se muestra en la consola del backend y se introduce en el formulario junto a la nueva contraseña. Caduca en 15 minutos y se usa una sola vez. Cerrar sesión o cambiar contraseña invalida todas las sesiones de la cuenta. El modo de demostración y la entrega manual de códigos son para uso local. Antes de exponer el servicio, desactiva DEMO, configura HTTPS y COOKIE_SECURE=true, aprovisiona las cuentas de operación y sustituye la consola por un canal privado de recuperación.

## API REST

El portal usa una cookie HttpOnly. En Postman toma el campo `token` de la respuesta del login y elige Authorization → Bearer Token. El JWT dura ocho horas.

| Método | Ruta | Uso |
|---|---|---|
| POST | /api/auth/register | correo, contrasena y nombre opcional |
| POST | /api/auth/login | correo y contrasena. También admite username y password |
| POST | /api/auth/recover | correo o usuario en el campo correo |
| POST | /api/auth/reset | token de recuperación y contrasena nueva |
| GET | /api/me | Identidad autenticada |
| POST | /api/auth/logout | Revocar acceso |
| POST | /api/envios | Crear un envío propio |
| GET | /api/envios | Listar los envíos propios |
| GET | /api/envios/:id | Consultar un envío |
| PUT | /api/envios/:id | Editar campos de un pedido pendiente o sin ruta |
| DELETE | /api/envios/:id | Eliminar un pedido pendiente o sin ruta |

Ejemplo para crear un envío pendiente. Usa el campo `id` de la respuesta en las operaciones posteriores.

```json
{
  "descripcion": "Repuestos",
  "pesoKg": 3,
  "destino": "Recogida",
  "origen": "Entrega",
  "pedidoCoords": { "lat": -0.195, "lng": -78.485 },
  "origenCoords": { "lat": -0.21, "lng": -78.49 }
}
```

Al indicar vehicleId se necesita también el socketId de la conexión que reservó el vehículo. El servidor toma la identidad del JWT. Devuelve 401 sin autenticación válida, 403 para un rol sin permiso, 404 para envíos inexistentes o ajenos y 409 para conflictos de reserva o estado.

## Comunicación distribuida

- El navegador usa HTTP para cuentas y pedidos. Socket.io sincroniza roles, reservas, asignaciones, incidencias y telemetría.
- El backend consulta OSRM con tres coordenadas y perfil de conducción. El servicio público requiere internet. Puedes configurar OSRM_URL para otra instancia. Si no encuentra una vía a menos de 500 m de cada punto o falla la conexión, el envío queda sin ruta y el vehículo se libera.
- El backend envía los dos tramos comprimidos al simulador por UDP (41235). El simulador devuelve su posición por UDP (41234) cada dos segundos. Leaflet anima los giros. El viaje es acelerado y la pausa de recogida dura cuatro segundos.
- Para separar equipos configura SIMULATOR_HOST en el backend y GATEWAY_HOST en el simulador con las IP respectivas. Usa los mismos puertos UDP en ambos.
- Un viaje interrumpido por reinicio del backend vuelve a pendiente. Reinicia también el simulador. Las reservas temporales, la posición GPS en vivo y las conexiones quedan en memoria. El simulador sincroniza la flota al arrancar y cada 15 segundos.

## Datos en MongoDB Compass

Abre `despacho_logistico` y actualiza la lista de colecciones. Ejecuta un solo backend por base de datos. Antes de actualizar una instalación anterior cierra el servidor antiguo y respalda la base.

| Colección | Datos |
|---|---|
| usuarios | Identificador de acceso, rol, hash de contraseña y versión para revocar sesiones |
| clientes | Nombre, teléfono, empresa y usuarioId |
| choferes | Nombre, teléfono, cédula, licencia, vehicleId y usuarioId |
| administradores | Nombre, teléfono, permisos del perfil y usuarioId. La autorización del portal sigue basándose en el rol |
| vehiculos | Placa, marca, modelo, tipo, capacidad y coordenadas de la base |
| rutas | Rutas planificadas por administración |
| envios | Envíos, estado, preferencia de vehículo y geometría del recorrido |
| incidencias | Novedades del chofer, ubicación, estado y respuesta del administrador |
| notificaciones | Destinatario, mensaje, fecha y estado de lectura. Al conectar se muestran las últimas 50 |

Al iniciar se migran las fichas anteriores. Se mantiene el valor de `usuarios._id` en `usuarioId` y los enlaces a envíos. Por ejemplo, filtra `usuarios` por `{ "_id": "CH1" }` y luego `choferes` por `{ "usuarioId": "CH1" }`. Los perfiles no incluyen contraseñas. La migración utiliza claves únicas y conserva los datos de perfiles ya separados.

## Pruebas

Con MongoDB en 127.0.0.1:27017, ejecuta `cd backend; npm test`. Las pruebas crean y eliminan su propia base aleatoria. Comprueban migración, recarga tras dos arranques, JWT, permisos, CRUD, Socket.io, UDP, trazado y movimiento. OSRM se simula localmente.
