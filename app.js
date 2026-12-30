'use strict';

const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const SAVED_KEY = 'bombacasa_wifi_v1';

const $ = (id) => document.getElementById(id);

let device = null;
let rxChar = null;
let txChar = null;
let connected = false;
let rxBuffer = '';
let networks = [];
let scanPending = false;
let pendingConnect = null;
let status = null;
let lastStatusAt = 0;
let cierreBleEsperado = false;

function getSaved() {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY) || '{}'); }
  catch { return {}; }
}

function setSaved(obj) {
  localStorage.setItem(SAVED_KEY, JSON.stringify(obj));
}

function toast(msg, kind) {
  const t = document.createElement('div');
  t.className = 'toast' + (kind ? ' ' + kind : '');
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 3800);
}

function fmtDur(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}

function signalLevel(rssi) {
  if (rssi >= -55) return 4;
  if (rssi >= -67) return 3;
  if (rssi >= -78) return 2;
  return 1;
}

function rssiText(rssi) {
  if (rssi >= -55) return 'Excelente';
  if (rssi >= -67) return 'Buena';
  if (rssi >= -78) return 'Aceptable';
  return 'Débil';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

async function writeChunk(chunk) {
  if (!rxChar) return;
  if (rxChar.properties && rxChar.properties.writeWithoutResponse &&
      rxChar.writeValueWithoutResponse) {
    await rxChar.writeValueWithoutResponse(chunk);
  } else {
    await rxChar.writeValue(chunk);
  }
}

async function sendCmd(cmd) {
  if (!rxChar || !connected) return;
  const data = new TextEncoder().encode(cmd + '\n');
  for (let i = 0; i < data.length; i += 18) {
    try {
      await writeChunk(data.slice(i, i + 18));
    } catch (e) {
      toast('Error enviando datos al equipo', 'bad');
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function connectBle() {
  const errEl = $('btError');
  errEl.textContent = '';
  if (!navigator.bluetooth) {
    errEl.textContent = 'Este navegador no soporta Bluetooth. Usa Chrome o Edge (Android, Windows o macOS).';
    return;
  }
  const btn = $('btnConnect');
  btn.disabled = true;
  btn.textContent = 'Buscando equipo...';
  try {
    device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [NUS_SERVICE] }],
      optionalServices: [NUS_SERVICE]
    });
    device.addEventListener('gattserverdisconnected', onDisconnected);
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(NUS_SERVICE);
    txChar = await service.getCharacteristic(NUS_TX);
    rxChar = await service.getCharacteristic(NUS_RX);
    await txChar.startNotifications();
    txChar.addEventListener('characteristicvaluechanged', onTx);
    connected = true;
    rxBuffer = '';
    status = null;
    cierreBleEsperado = false;
    showApp();
    setConnState(true);
    const savedNow = getSaved();
    for (const ssid of Object.keys(savedNow)) {
      await sendCmd(`SAVE|${ssid}|${savedNow[ssid]}`);
    }
    await sendCmd('STATUS');
    requestScan();
  } catch (e) {
    errEl.textContent = (e && e.message) ? e.message : 'No se pudo conectar con el equipo.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Buscar y conectar por Bluetooth';
  }
}

function onTx(ev) {
  const txt = new TextDecoder().decode(ev.target.value);
  rxBuffer += txt;
  let idx;
  while ((idx = rxBuffer.indexOf('\n')) >= 0) {
    const line = rxBuffer.slice(0, idx).replace(/\r$/, '');
    rxBuffer = rxBuffer.slice(idx + 1);
    if (line) handleLine(line);
  }
}

function showApp() {
  $('view-connect').classList.add('hidden');
  $('view-app').classList.remove('hidden');
  renderSaved();
  renderNetworks();
}

function setConnState(ok) {
  const pill = $('connPill');
  pill.textContent = ok ? 'Conectado' : 'Desconectado';
  pill.classList.toggle('ok', ok);
}

function onDisconnected() {
  connected = false;
  rxChar = null;
  txChar = null;
  setConnState(false);
  $('view-app').classList.add('hidden');
  $('view-connect').classList.remove('hidden');
  if (cierreBleEsperado) {
    cierreBleEsperado = false;
    toast('Equipo configurado. Bluetooth cerrado.', 'ok');
    $('btError').textContent = 'Listo: el equipo ya está en el modo elegido. Puedes controlarlo desde su página web.';
    return;
  }
  toast('Conexión Bluetooth perdida', 'bad');
  $('btError').textContent = 'Se perdió la conexión. Pulsa 4 veces el botón del equipo y mantenlo 3 s, y vuelve a conectar.';
}

function handleLine(line) {
  const p = line.split('|');
  switch (p[0]) {
    case 'HELLO':
      $('connSub').textContent = 'Equipo conectado · ' + (p[1] || 'BombaCasa');
      break;
    case 'ST':
      parseStatus(p);
      break;
    case 'NET':
      networks.push({
        ssid: p[1] || '',
        rssi: parseInt(p[2], 10) || -100,
        enc: parseInt(p[3], 10) || 0
      });
      break;
    case 'SCAN_END':
      finishScan();
      break;
    case 'WIFI':
      onWifiResult(p);
      break;
    case 'MODE':
      toast(`Modo ${p[2] || ''} aplicado en el equipo`, 'ok');
      break;
    default:
      break;
  }
}

function parseStatus(p) {
  status = {
    modo: p[1] === 'MANUAL' ? 'MANUAL' : 'AUTO',
    bomba: p[2] === '1',
    sensor: p[3] === '1',
    boton: p[4] === '1',
    led: parseInt(p[5], 10) || 0,
    esperaMotor: parseInt(p[6], 10),
    esperaFlotador: parseInt(p[7], 10),
    horoOn: parseInt(p[8], 10) || 0,
    horoOff: parseInt(p[9], 10) || 0,
    wifi: p[10] === '1',
    ssid: p[11] || '',
    rssi: parseInt(p[12], 10) || 0,
    ip: p[13] || ''
  };
  lastStatusAt = Date.now();
  renderStatus();
}

function renderStatus() {
  if (!status) return;
  const s = status;

  const cardPump = $('cardPump');
  cardPump.classList.toggle('on', s.bomba);
  $('pumpCore').textContent = s.bomba ? 'ON' : 'OFF';
  $('vPump').textContent = s.bomba ? 'ENCENDIDA' : 'APAGADA';

  $('vMode').textContent = s.modo === 'AUTO' ? 'Automático' : 'Manual';
  $('vModeSub').textContent = s.modo === 'AUTO'
    ? 'La bomba la decide el sensor de nivel'
    : 'La bomba la decides tú con el botón';

  $('vSensor').textContent = s.sensor ? 'Pide agua' : 'Tanque lleno';
  $('vSensorSub').textContent = s.sensor
    ? 'Nivel bajo detectado en el flotador'
    : 'El flotador no pide agua';

  $('vBtn').textContent = s.boton ? 'Presionado' : 'En reposo';
  $('vBtnSub').textContent = s.boton
    ? 'El botón físico está pulsado ahora mismo'
    : 'Botón físico libre';

  const led = Math.max(0, Math.min(100, s.led));
  $('vLed').style.width = led + '%';
  $('vLedTxt').textContent = led + ' % de brillo';

  const waits = [];
  if (s.esperaMotor >= 0) {
    waits.push(`Protección del motor: la bomba cambiará en ${s.esperaMotor} s`);
  }
  if (s.esperaFlotador >= 0) {
    waits.push(`Confirmando nivel del flotador: se aplicará en ${s.esperaFlotador} s`);
  }
  if (waits.length === 0) {
    $('vWait').textContent = 'Sin esperas activas';
    $('vWaitSub').textContent = 'Nada pendiente en este momento';
  } else {
    $('vWait').textContent = waits[0];
    $('vWaitSub').textContent = waits.length > 1 ? waits[1] : 'Cuenta regresiva en curso';
  }

  $('vHoroOn').textContent = fmtDur(s.horoOn);
  $('vHoroOff').textContent = fmtDur(s.horoOff);

  if (s.wifi) {
    $('vWifi').textContent = s.ssid || 'Conectado';
    $('vWifiSub').textContent = `Señal ${rssiText(s.rssi).toLowerCase()} (${s.rssi} dBm) · IP ${s.ip}`;
    $('wifiState').textContent = `Conectado a ${s.ssid}`;
  } else {
    $('vWifi').textContent = 'Sin WiFi';
    $('vWifiSub').textContent = 'Configura una red en la pestaña WiFi';
    $('wifiState').textContent = 'Sin conexión WiFi';
  }

  $('lastUpdate').textContent = 'Actualizado ' + new Date().toLocaleTimeString() +
    ' · el equipo envía datos cada 0,5 s';
}

function elegirModo(modo) {
  $('modeModal').classList.add('hidden');
  cierreBleEsperado = true;
  sendCmd('MODE|' + modo);
  toast(modo === 'AUTO' ? 'Modo automático seleccionado' : 'Modo manual seleccionado', 'ok');
}

function requestScan() {
  if (!connected) return;
  networks = [];
  scanPending = true;
  renderNetworks();
  sendCmd('SCAN');
}

function finishScan() {
  scanPending = false;
  networks.sort((a, b) => b.rssi - a.rssi);
  renderNetworks();
}

function renderNetworks() {
  const list = $('netList');
  if (!list) return;
  list.innerHTML = '';

  if (scanPending) {
    const d = document.createElement('div');
    d.className = 'card scanning';
    d.innerHTML = '<div class="spinner"></div>Buscando redes WiFi cercanas...';
    list.appendChild(d);
    return;
  }

  if (networks.length === 0) {
    const d = document.createElement('div');
    d.className = 'card scanning';
    d.textContent = 'No se encontraron redes. Pulsa "Buscar redes".';
    list.appendChild(d);
    return;
  }

  const saved = getSaved();

  networks.forEach((net) => {
    const isSaved = typeof saved[net.ssid] === 'string';
    const level = signalLevel(net.rssi);

    const wrap = document.createElement('div');
    wrap.className = 'card';

    const row = document.createElement('div');
    row.className = 'net';
    row.innerHTML =
      `<span class="name">${escapeHtml(net.ssid)}</span>` +
      (isSaved ? '<span class="badge">Guardada</span>' : '') +
      (net.enc ? '<span class="lock">🔒</span>' : '') +
      '<span class="sig">' +
      [1, 2, 3, 4].map((n) => `<i class="${n <= level ? 'on' : ''}"></i>`).join('') +
      '</span>';

    if (isSaved) {
      row.addEventListener('click', () => doConnect(net.ssid, saved[net.ssid], false));
      wrap.appendChild(row);
    } else if (!net.enc) {
      row.addEventListener('click', () => doConnect(net.ssid, '', true));
      wrap.appendChild(row);
    } else {
      const form = document.createElement('div');
      form.className = 'netform hidden';

      const input = document.createElement('input');
      input.type = 'password';
      input.placeholder = 'Contraseña de la red';
      input.autocomplete = 'off';

      const label = document.createElement('label');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = true;
      label.appendChild(chk);
      label.appendChild(document.createTextNode('Recordar'));

      const btn = document.createElement('button');
      btn.className = 'btn small';
      btn.textContent = 'Conectar';
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        doConnect(net.ssid, input.value, chk.checked);
      });

      row.addEventListener('click', () => {
        form.classList.toggle('hidden');
        if (!form.classList.contains('hidden')) input.focus();
      });

      form.appendChild(input);
      form.appendChild(label);
      form.appendChild(btn);
      wrap.appendChild(row);
      wrap.appendChild(form);
    }
    list.appendChild(wrap);
  });
}

async function doConnect(ssid, pass, remember) {
  pendingConnect = { ssid, pass, remember };
  $('wifiState').textContent = `Conectando a ${ssid}...`;
  toast(`Conectando a ${ssid}...`);
  await sendCmd(`CONN|${ssid}|${pass}`);
}

function onWifiResult(p) {
  const ok = p[1] === 'OK';
  const ssid = p[2] || '';
  if (ok) {
    if (pendingConnect && pendingConnect.remember) {
      const saved = getSaved();
      saved[ssid] = pendingConnect.pass;
      setSaved(saved);
    }
    pendingConnect = null;
    const ip = p[3] || '';
    $('wifiState').textContent = `Conectado a ${ssid}`;
    toast(`Conectado a ${ssid} · IP ${ip}`, 'ok');
    renderSaved();
    renderNetworks();
    $('modeModal').classList.remove('hidden');
  } else {
    pendingConnect = null;
    $('wifiState').textContent = `No se pudo conectar a ${ssid}`;
    toast(`No se pudo conectar a ${ssid}. Revisa la contraseña.`, 'bad');
    renderNetworks();
  }
}

function renderSaved() {
  const saved = getSaved();
  const keys = Object.keys(saved);
  const wrap = $('savedWrap');
  if (keys.length === 0) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  const box = $('savedList');
  box.innerHTML = '';

  const chips = document.createElement('div');
  chips.className = 'chips';

  keys.forEach((ssid) => {
    const chip = document.createElement('span');
    chip.className = 'chip';

    const label = document.createElement('span');
    label.textContent = ssid;
    label.addEventListener('click', () => doConnect(ssid, saved[ssid], false));

    const del = document.createElement('button');
    del.textContent = '✕';
    del.title = 'Olvidar red';
    del.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const s = getSaved();
      delete s[ssid];
      setSaved(s);
      renderSaved();
      renderNetworks();
    });

    chip.appendChild(label);
    chip.appendChild(del);
    chips.appendChild(chip);
  });

  box.appendChild(chips);
}

function init() {
  $('btnConnect').addEventListener('click', connectBle);
  $('btnScan').addEventListener('click', requestScan);
  $('btnModeAuto').addEventListener('click', () => elegirModo('AUTO'));
  $('btnModeManual').addEventListener('click', () => elegirModo('MANUAL'));

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.tabpane').forEach((p) => p.classList.add('hidden'));
      tab.classList.add('active');
      $('tab-' + tab.dataset.tab).classList.remove('hidden');
    });
  });

  $('btHint').textContent = navigator.bluetooth
    ? 'Funciona en Chrome o Edge (Android, Windows, macOS).'
    : 'Tu navegador no soporta Bluetooth. Abre esta página en Chrome o Edge.';

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  renderSaved();
  setInterval(() => {
    if (connected && status && (Date.now() - lastStatusAt) > 3000) {
      $('lastUpdate').textContent = 'Sin datos recientes del equipo...';
    }
  }, 1000);
}

document.addEventListener('DOMContentLoaded', init);


