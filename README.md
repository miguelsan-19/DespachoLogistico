# Centro de Despacho Logístico

En el Laboratorio 1 se trabajó con sockets UDP y en el Laboratorio 2 se incorporaron WebSockets para sincronizar el mapa y los envíos en tiempo real.

## Arquitectura

```
simulator (UDP) --> backend: gateway UDP --> Socket.io --> frontend (dashboard + mapa)
```

- **simulator/fleet-simulator.js** simula el recorrido de los vehículos y envía su ubicación, velocidad y estado por UDP cada dos segundos.
- **backend/server.js** recibe la telemetría mediante un gateway UDP y la distribuye con Socket.io a los navegadores conectados. También gestiona los envíos y las incidencias.
- **frontend/** contiene el panel web con el mapa en vivo de Leaflet y las métricas de la flota.

## Cómo correrlo

Antes de iniciar, asegúrate de que MongoDB esté en ejecución. Si aún no tienes `backend/.env`, copia `backend/.env.example` como `backend/.env`, revisa `MONGO_URI` y asigna a `JWT_SECRET` una clave aleatoria de al menos 32 caracteres.

Abre dos terminales desde la raíz del proyecto.

**Terminal 1 — Backend**

```bash
cd backend
npm install
npm start
```

El panel está disponible en http://localhost:3000 y el gateway UDP escucha en el puerto 41234.

**Terminal 2 — Simulador**

```bash
cd simulator
node fleet-simulator.js
```

Los vehículos V001, V002 y V003 permanecen en su base hasta que se les asigna un envío.

### Probar el retiro con foto

1. Abre el portal del cliente y el del chofer en sesiones distintas (por ejemplo, una ventana normal y otra privada). Despacha un envío con el vehículo de ese chofer.
2. Al llegar a la recogida, el simulador se detiene. El cliente ve **Retiro en proceso** y el chofer recibe el formulario. Si lo cierra, puede abrirlo de nuevo en **Mi jornada**.
3. El chofer toma o selecciona una foto del paquete, revisa la vista previa y confirma el retiro. Si hay un problema, puede cerrar el formulario y reportar una novedad sin reanudar el recorrido.
4. El servidor guarda la foto, el identificador del chofer y la hora en MongoDB. El cliente recibe el aviso de salida. Al llegar al destino, el simulador completa la entrega y se libera el vehículo.

## Roles

- **Administrador**. Supervisa la flota en el mapa, registra clientes, choferes y vehículos, planifica rutas y atiende incidencias.
- **Cliente**. Crea envíos, consulta sus pedidos y sigue el recorrido del vehículo.
- **Chofer**. Consulta su vehículo y la ruta asignada, reporta incidencias y confirma la recogida con una foto.

## Laboratorio 3 — API REST

Se adaptó el ejemplo de reservas del laboratorio a la gestión de envíos del proyecto.

- Se implementaron el registro, el inicio de sesión y la recuperación de contraseña. Las contraseñas se protegen con bcrypt y los tokens JWT permiten validar el acceso a las rutas protegidas.
- Se implementó el CRUD de envíos en `/api/envios`. Cada cliente puede crear y consultar sus propios envíos, así como editar o eliminar los que estén pendientes o sin ruta.
- Se integró MongoDB mediante Mongoose para guardar las cuentas, los perfiles de cada rol, los vehículos, las rutas, los envíos, las incidencias y las notificaciones.

## Laboratorio 4 — Logs

Se integraron al proyecto los logs del laboratorio, con Winston, winston-daily-rotate-file y Morgan.

Los mensajes se muestran en la consola y se guardan en `backend/logs/`, carpeta que no se sube a Git:

- `application-AAAA-MM-DD.log`: registro diario. Rota al llegar a 20 MB, comprime los archivos antiguos y los conserva 10 días.
- `error.log`: solo los errores.

Se registran:

- Las peticiones HTTP, sin los parámetros de la URL.
- Las rutas no encontradas (404), los accesos no autorizados (401) y los errores del servidor.
- El registro de cuentas, el inicio y cierre de sesión y la recuperación de contraseña.
- La creación, edición y eliminación de envíos.
- Los eventos del gateway UDP y de Socket.io. La telemetría normal no se registra.

Las contraseñas, los tokens y los códigos de recuperación no se guardan en los archivos de log. El código de recuperación se muestra únicamente en la consola del backend.

Para ver cuántas entradas hay de cada nivel en el log más reciente:

```bash
cd backend
npm run logs
```

El mismo resumen está disponible en `GET /api/logs/resumen`, solo para el administrador. Con la sesión de administrador iniciada, abre http://localhost:3000/api/logs/resumen.

## Validaciones

Todas las entradas se validan en el servidor (`backend/validacion.js`) y en los formularios, con las mismas reglas:

- **Vehículo**: placa `ABC-1234` única, marca, modelo, tipo de la lista y capacidad de 50 a 30 000 kg.
- **Chofer**: nombre (solo letras), cédula ecuatoriana válida y única, tipo de licencia (A, B, C…), teléfono `0XXXXXXXXX`.
- **Cliente**: nombre, empresa y teléfono.
- **Cuentas**: correo válido; contraseña de 8 a 72 caracteres con letras y números.
- **Envíos**: descripción, direcciones, peso (no mayor a la capacidad del vehículo) y coordenadas distintas.
- **Rutas**: nombre único, origen y destino distintos, vehículo/chofer existentes y estado válido.
- **Novedades**: tipo, prioridad y descripción de 5 a 500 caracteres.

## Inicio de sesión con Google (OAuth 2.0)

1. En [Google Cloud Console](https://console.cloud.google.com/apis/credentials) crea un **ID de cliente de OAuth** de tipo *Aplicación web*.
2. Agrega como URI de redirección autorizado: `http://localhost:3000/api/auth/google/callback`.
3. Copia el ID y el secreto en `backend/.env`:

```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

Al reiniciar el backend aparece el botón **Continuar con Google**. Se usa el flujo *authorization code* con PKCE y `state`. Si el correo de Google ya existe, se vincula a esa cuenta; si no, se crea una cuenta nueva.

El rol de la cuenta nueva depende del dominio: las cuentas de Google del dominio `espe.edu.ec` (variable `GOOGLE_DOMINIO_ADMIN`) entran como **administrador** y las demás como **cliente**. Se comprueba el dominio que certifica Google (`hd`), no solo el final del correo. Las cuentas que ya existían conservan su rol.
