# BombaCasa — PWA de control y monitoreo

PWA para configurar el WiFi del equipo **BombaCasa** por Bluetooth (BLE) y monitorearlo en tiempo real.

## Cómo se usa

1. En el control físico, pulsa el botón **4 veces seguidas** y luego **mantenlo pulsado 3 segundos** para activar el Bluetooth del equipo (suena una melodía distinta).
2. Abre la PWA en **Chrome o Edge** (Android, Windows o macOS) por HTTPS (por ejemplo GitHub Pages).
3. Pulsa **Buscar y conectar por Bluetooth** y elige el equipo **BombaCasa**.
4. Pestaña **WiFi**: se listan las redes cercanas.
   - Si la red ya está guardada en el dispositivo, basta con tocarla: se conecta sola.
   - Si no, escribe la contraseña y pulsa **Conectar** (con «Recordar» se guarda en este dispositivo para la próxima vez).
5. Pestaña **Monitor**: estado en vivo de todo el equipo (bomba, modo, sensor de nivel, botón físico, LED, esperas de 5 s / 10 s, horómetro y estado WiFi con IP y señal).

## Publicar en GitHub Pages

```
git add -A
git commit -m "PWA BombaCasa"
git branch -M main
git remote add origin https://github.com/RicardoNajera/BombaCasa.git
git push -u origin main
```

En GitHub: Settings → Pages → Deploy from branch → `main` → `/ (root)`.

## Protocolo BLE (Nordic UART Service)

- Servicio: `6e400001-b5a3-f393-e0a9-e50e24dcca9e`
- RX (escritura, PWA → equipo): `6e400002-b5a3-f393-e0a9-e50e24dcca9e`
- TX (notificaciones, equipo → PWA): `6e400003-b5a3-f393-e0a9-e50e24dcca9e`

Comandos (texto terminado en `\n`):

- `SCAN`
- `CONN|ssid|password`
- `SAVE|ssid|password`
- `MODE|AUTO` / `MODE|MANUAL`
- `STATUS`
- `PING`

Mensajes del equipo:

- `HELLO|BombaCasa|1`
- `ST|modo|bomba|sensor|boton|led|esperaMotor|esperaFlotador|horoOn|horoOff|wifi|ssid|rssi|ip`
- `NET|ssid|rssi|seg`
- `SCAN_END|n`
- `WIFI|OK|ssid|ip|rssi`
- `WIFI|FAIL|ssid`
