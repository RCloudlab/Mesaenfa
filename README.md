# Mesaenfa

Punto de venta para bar: mapa de mesas, comanda, cuenta, cobro y corte. Es una web que se usa desde el navegador del teléfono o tablet. No tiene dependencias: solo Node.js 22.13 o más nuevo.

## Subirlo a Railway

En Railway: New Project, Deploy from GitHub repo, y elegir este repositorio. Cada `git push` a `main` lo actualiza solo.

Luego, en el panel de Railway, dentro del servicio:

1. **Volume:** clic derecho en el servicio, Attach volume, ruta `/data`. Ahí vive la base de datos; sin volumen los datos se borran en cada despliegue.
2. **Variables:** `SETUP_CODE` con un texto largo y secreto. Sin ella se rechaza el alta inicial.
3. **Settings, Networking, Generate Domain:** esa es la dirección que se abre en el teléfono.

Usar una sola réplica. El volumen, el puerto, el https y la hora de México se configuran solos; para otra zona horaria, definir `TZ` (por ejemplo `America/Tijuana`). 

## Primera vez

La pantalla inicial pide:

- **Código de instalación:** el valor de `SETUP_CODE`.
- **Nombre del bar, nombre del encargado y su PIN** de 4 números.
- **Clave del bar:** mínimo 8 caracteres. Se pide una sola vez en cada teléfono nuevo.

En iPhone: abrir en Safari, Compartir, "Agregar a inicio".

## Probarlo en la computadora

```
npm start
```

o doble clic en `iniciar.bat`. Abre `http://localhost:8080`. En local no hace falta `SETUP_CODE`.

Variables opcionales: `PORT`, `BARPOS_DATA` (carpeta de datos) y `TRUST_PROXY=1` si se pone detrás de otro proxy que no sea Railway.

## Cómo se usa

- **Mesero:** entra con su PIN, elige la mesa en el mapa o en las tarjetas y toca los productos. El botón de abajo abre la cuenta para imprimir o cobrar.
- **Encargado:** además ve **Editar plano** (debajo del mapa: arrastrar mesas, cambiarles número, tamaño y para cuántas personas son, agregar o quitar mesas, paredes y zonas) y los ajustes (productos, categorías, personal, corte, sistema).

- **Zonas:** cada mesa es de una zona (Techo, Periqueras, Pasto) y cada zona numera desde 1. En Editar plano se cambian nombres y colores, y "1 2 3" vuelve a numerar la zona.
- **Plantillas por día:** en Editar plano, **+ Plantilla** copia el acomodo y se eligen sus días; entra sola a las 6 am. La primera cubre los demás días y **Usar hoy** pone cualquiera solo por hoy. Una mesa con cuenta abierta sigue en el mapa hasta cobrarse.
- **Nombre de la cuenta:** al tomar el pedido, "Agregar nombre". Sale en el mapa, en preparación, en los avisos y en el ticket.
- **Dividir el pago:** al cobrar, una cuenta se puede pagar con varias formas de pago; el corte suma cada parte en la suya.
- **Pedidos por rondas:** los productos se juntan y salen al tocar **Enviar**. Los comentarios (sin hielo, poco dulce...) se eligen con botones; se cambian en Administrar, Categorías.
- **Preparación** (la campana): lista de rondas para barra o cocina. Al tocar **Listo** el producto queda entregado y se le avisa a quien lo pidió. En el mapa, el número de la esquina es lo que falta servir.
- **Avisos:** con la app abierta salen arriba y suenan. Para recibirlos con el teléfono bloqueado hace falta https (Railway), agregar la app a inicio en iPhone (iOS 16.4 o más nuevo) y tocar "Activar avisos".
- **Puesto "Prepara":** esa persona entra directo a Preparación. Cada categoría o producto dice si va a barra, a cocina o no se prepara.
- **Otra ronda:** repite la última ronda de la mesa. **Efectivo:** calcula el cambio.
- **Menú base:** la carta de Club Hell, en `server/menu.js`. Se carga una sola vez; después todo se cambia en Administrar. CH y G son tamaño chico y grande.
- El plano inicial sigue el croquis del local (`PLAN` en `server/db.js`) y se aplica una sola vez.

## Seguridad

- **Teléfonos autorizados:** un equipo solo ve el teclado de PIN después de poner la clave del bar. El encargado puede quitar un teléfono desde Sistema.
- **PIN** con hash; 5 intentos fallidos bloquean ese teléfono 60 segundos, sin afectar a los demás. 20 claves del bar incorrectas en una hora cierran el alta de teléfonos 15 minutos.
- El mesero solo quita un producto que él mismo agregó en los últimos 3 minutos. Después, o para cancelar una cuenta, hace falta el PIN del encargado.
- Nada se borra: cancelaciones, cambios de precio y de stock quedan en "Movimientos" del corte.
- Cada venta guarda el precio del momento.
- El día del corte termina a las 6 am.

## Sin internet

- La pantalla queda guardada en el teléfono y abre aunque no haya señal.
- Los productos que se tocan se guardan en el teléfono y se envían solos al volver el internet, sin duplicarse.
- Sin señal no se puede cobrar, imprimir ni ver lo que agregaron otros teléfonos.

## Impresión

"Cuenta" muestra el ticket y el botón Imprimir usa la impresión del teléfono (AirPrint en iPhone), así que la impresora debe ser compatible con AirPrint. La opción "Impresora de red" de Sistema solo sirve si el servidor corre dentro del bar.

## Datos y respaldos

Todo vive en `barpos.db` dentro del volumen (o `data/` en local). Cada día se guarda una copia en `backups/` (se conservan 30).

## Estructura

- `server/index.js`: servidor web y archivos estáticos.
- `server/api.js`: rutas y reglas del negocio.
- `server/db.js`: tablas, migraciones y datos de ejemplo.
- `server/floor.js`: zonas y plantillas del plano por día.
- `server/auth.js`: teléfonos autorizados, PIN y sesiones.
- `server/printer.js`: tickets.
- `server/push.js`: notificaciones al teléfono.
- `server/backup.js`: respaldo diario.
- `public/`: la pantalla sin librerías; `icons.js` son los íconos, `fonts/` las letras (licencia OFL) y `sw.js` permite abrir sin señal.
