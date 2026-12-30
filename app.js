'use strict';

const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
const SAVED_KEY = 'bombacasa_wifi_v1';
const IP_KEY = 'bombacasa_ip';
const DEV_KEY = 'bombacasa_dev';
const MQTT_URL = 'wss://broker.emqx.io:8084/mqtt';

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
let resultNext = 'mode';
let resultTimer = null;
let redirTimer = null;
let mqttClient = null;
let cloudConectado = false;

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

function fmtHMS(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (n) => String(n).padStart(2, '0');
  return `${p(h)}:${p(m)}:${p(s)}`;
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
  if (connected && rxChar) {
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
    return;
  }
  if (mqttClient && cloudConectado) {
    const id = localStorage.getItem(DEV_KEY);
    if (id) mqttClient.publish(`bombacasa/${id}/cmd`, cmd);
  }
}

function connectCloud() {
  if (typeof mqtt === 'undefined') return false;
  if (mqttClient) return true;
  const id = localStorage.getItem(DEV_KEY);

  if (id) {
    showView('view-dash');
    $('lastUpdate').textContent = 'Conectando a la nube...';
  } else {
    showView('view-redirect');
    $('redirSub').textContent = 'Buscando tu equipo en la nube...';
  }

  try {
    mqttClient = mqtt.connect(MQTT_URL, {
      clientId: 'pwa_' + Math.random().toString(16).slice(2, 10),
      reconnectPeriod: 4000,
      connectTimeout: 6000,
      keepalive: 30
    });
  } catch (e) {
    return false;
  }

  mqttClient.on('connect', () => {
    cloudConectado = true;
    setConnState(true);
    const cur = localStorage.getItem(DEV_KEY);
    if (cur) {
      mqttClient.subscribe(`bombacasa/${cur}/status`, { qos: 0 });
      mqttClient.publish(`bombacasa/${cur}/cmd`, 'STATUS');
      $('lastUpdate').textContent = 'Conectado a la nube · esperando datos...';
    } else {
      mqttClient.subscribe('bombacasa/+/status');
    }
  });

  mqttClient.on('message', (topic, payload) => {
    const m = /^bombacasa\/([0-9a-f]+)\/status$/.exec(topic);
    if (m) {
      const topicId = m[1];
      const cur = localStorage.getItem(DEV_KEY);
      if (!cur) {
        localStorage.setItem(DEV_KEY, topicId);
        mqttClient.unsubscribe('bombacasa/+/status');
        mqttClient.subscribe(`bombacasa/${topicId}/status`, { qos: 0 });
        mqttClient.publish(`bombacasa/${topicId}/cmd`, 'STATUS');
        showView('view-dash');
        toast('Equipo encontrado en la nube: ' + topicId, 'ok');
      } else if (topicId !== cur) {
        return;
      }
    }
    const txt = payload.toString();
    txt.split(/\r?\n/).forEach((l) => {
      const s = l.trim();
      if (s) handleLine(s);
    });
  });

  const caido = () => {
    cloudConectado = false;
    setConnState(false);
  };
  mqttClient.on('close', caido);
  mqttClient.on('offline', caido);
  return true;
}

function showView(id) {
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  $(id).classList.remove('hidden');
}

function setConnState(ok) {
  const pill = $('connPill');
  pill.textContent = ok ? 'Conectado' : 'Desconectado';
  pill.classList.toggle('ok', ok);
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
    networks = [];
    scanPending = false;
    setConnState(true);
    showView('view-connecting');
    $('connSsid').textContent = 'Leyendo la configuración del equipo...';
    await sendCmd('INFO');
    await sendCmd('STATUS');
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

function onDisconnected() {
  connected = false;
  rxChar = null;
  txChar = null;
  setConnState(false);
  showView('view-connect');
  toast('Conexión Bluetooth perdida', 'bad');
  $('btError').textContent = 'Se perdió la conexión. Pulsa 4 veces el botón del equipo y mantenlo 3 s, y vuelve a conectar.';
}

function handleLine(line) {
  const p = line.split('|');
  switch (p[0]) {
    case 'HELLO':
      onHello(p);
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
    case 'OTA':
      toast('Actualización de firmware iniciada en el equipo', 'ok');
      break;
    default:
      break;
  }
}

function onHello(p) {
  const listaN = parseInt(p[3], 10) || 0;
  if (p[4]) {
    localStorage.setItem(DEV_KEY, p[4]);
  }
  $('connSub').textContent = 'Equipo conectado · ' + (p[1] || 'BombaCasa');
  if (listaN === 0) {
    showWifiView();
  } else {
    showView('view-mode');
  }
}

function showWifiView() {
  showView('view-wifi');
  $('wifiState').textContent = 'Buscando redes cercanas...';
  requestScan();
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
  $('wifiState').textContent = networks.length > 0
    ? `Se encontraron ${networks.length} redes. Elige la tuya.`
    : 'No se encontraron redes. Pulsa "Buscar redes".';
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
  showView('view-connecting');
  $('connSsid').textContent = `Conectando a ${ssid}...`;
  await sendCmd(`CONN|${ssid}|${pass}`);
}

function onWifiResult(p) {
  if (resultTimer) {
    clearTimeout(resultTimer);
    resultTimer = null;
  }
  const ok = p[1] === 'OK';
  const ssid = p[2] || '';
  const ico = $('resIcon');

  if (ok) {
    if (pendingConnect && pendingConnect.remember) {
      const saved = getSaved();
      saved[ssid] = pendingConnect.pass;
      setSaved(saved);
    }
    pendingConnect = null;
    const ip = p[3] || '';
    if (ip) localStorage.setItem(IP_KEY, ip);
    ico.textContent = '✓';
    ico.classList.remove('bad');
    $('resTitle').textContent = 'Conexión satisfactoria';
    $('resSub').textContent = `${ssid} · IP ${ip}`;
    $('resBtn').textContent = 'Continuar';
    resultNext = 'mode';
    showView('view-result');
    resultTimer = setTimeout(() => {
      resultTimer = null;
      if (!connected) return;
      if (resultNext === 'mode') showView('view-mode');
    }, 1800);
  } else {
    pendingConnect = null;
    ico.textContent = '✕';
    ico.classList.add('bad');
    $('resTitle').textContent = 'Conexión insatisfactoria';
    $('resSub').textContent = `No se pudo conectar a ${ssid}. Revisa la contraseña e inténtalo de nuevo.`;
    $('resBtn').textContent = 'Intentar de nuevo';
    resultNext = 'wifi';
    showView('view-result');
  }
}

function onResultBtn() {
  if (resultTimer) {
    clearTimeout(resultTimer);
    resultTimer = null;
  }
  if (resultNext === 'mode') {
    showView('view-mode');
  } else {
    showWifiView();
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
    ip: p[13] || '',
    bt: p[14] === '1'
  };
  lastStatusAt = Date.now();
  if (status.wifi && status.ip && status.ip !== '0.0.0.0') {
    localStorage.setItem(IP_KEY, status.ip);
  }
  renderStatus();
}

function renderStatus() {
  if (!status) return;
  const s = status;

  $('btBanner').classList.toggle('hidden', !s.bt);

  const pumpBox = $('pumpBox');
  pumpBox.classList.toggle('on', s.bomba);
  pumpBox.classList.toggle('off', !s.bomba);
  $('pumpCore').textContent = s.bomba ? 'ON' : 'OFF';
  $('vPump').textContent = s.bomba ? 'ENCENDIDA' : 'APAGADA';

  const esManual = s.modo === 'MANUAL';
  $('modeSwitch').classList.toggle('manual', esManual);
  $('msAuto').classList.toggle('active', !esManual);
  $('msManual').classList.toggle('active', esManual);
  const expl = $('modeExplain');
  expl.classList.toggle('manual', esManual);
  if (esManual) {
    expl.innerHTML = '<b>Estás en modo MANUAL.</b> Tú decides cuándo funciona la bomba: ' +
      'enciéndela o apágala con el botón de abajo, o con un toque del botón físico (espera 3 s). ' +
      'El sensor de nivel no actúa en este modo.';
  } else {
    expl.innerHTML = '<b>Estás en modo AUTOMÁTICO.</b> La bomba funciona sola con el sensor de nivel (flotador): ' +
      'se enciende si el nivel está bajo durante 10 s seguidos y se apaga cuando el tanque está lleno. ' +
      'El botón de abajo queda bloqueado en este modo.';
  }

  $('btnPump').disabled = (s.modo !== 'MANUAL');
  $('btnPump').textContent = s.modo !== 'MANUAL'
    ? 'Bomba controlada por el sensor'
    : (s.bomba ? 'Apagar bomba' : 'Encender bomba');
  $('ctrlSub').textContent = s.modo === 'MANUAL'
    ? (s.bomba ? 'Bomba encendida · control manual' : 'Bomba apagada · control manual')
    : 'La bomba la decide el sensor de nivel';

  $('vSensor').textContent = s.sensor ? 'Pide agua' : 'Tanque lleno';
  $('vSensorSub').textContent = s.sensor
    ? 'Nivel bajo detectado en el flotador'
    : 'El flotador no pide agua';

  $('vBtn').textContent = s.boton ? 'Presionado' : 'En reposo';
  $('vBtnSub').textContent = s.boton ? 'El botón físico está pulsado' : 'Botón físico libre';

  const orb = $('ledOrb');
  orb.classList.remove('breath', 'on', 'off');
  if (s.modo === 'AUTO') orb.classList.add('breath');
  else orb.classList.add(s.bomba ? 'on' : 'off');
  $('vLedTxt').textContent = s.modo === 'AUTO'
    ? 'Respiración automática (0 % ↔ 100 %)'
    : (s.bomba ? 'Encendido fijo al 100 %' : 'Apagado (0 %)');

  const waits = [];
  if (s.esperaMotor >= 0) waits.push(`Protección del motor: la bomba cambiará en ${s.esperaMotor} s`);
  if (s.esperaFlotador >= 0) waits.push(`Confirmando nivel del flotador: se aplicará en ${s.esperaFlotador} s`);
  if (waits.length === 0) {
    $('vWait').textContent = 'Sin esperas activas';
    $('vWaitSub').textContent = 'Nada pendiente en este momento';
  } else {
    $('vWait').textContent = waits[0];
    $('vWaitSub').textContent = waits.length > 1 ? waits[1] : 'Cuenta regresiva en curso';
  }

  $('vHoroOn').textContent = fmtHMS(s.horoOn);
  $('vHoroOff').textContent = fmtHMS(s.horoOff);

  if (s.wifi) {
    $('vWifi').textContent = s.ssid || 'Conectado';
    $('vWifiSub').textContent = `Señal ${rssiText(s.rssi).toLowerCase()} (${s.rssi} dBm) · IP ${s.ip}`;
  } else {
    $('vWifi').textContent = 'Sin WiFi';
    $('vWifiSub').textContent = 'Sin conexión a la red';
  }

  $('lastUpdate').textContent = 'Actualizado ' + new Date().toLocaleTimeString() +
    ' · el equipo envía datos cada 0,5 s';
}

function elegirModo(modo) {
  sendCmd('MODE|' + modo);
  toast(modo === 'AUTO' ? 'Modo automático seleccionado' : 'Modo manual seleccionado', 'ok');
  showView('view-dash');
  $('lastUpdate').textContent = 'Esperando datos del equipo...';
}

function init() {
  $('btnConnect').addEventListener('click', connectBle);
  $('btnScan').addEventListener('click', requestScan);
  $('btnRedirBle').addEventListener('click', () => {
    if (redirTimer) {
      clearTimeout(redirTimer);
      redirTimer = null;
    }
    showView('view-connect');
  });
  $('resBtn').addEventListener('click', onResultBtn);
  $('btnModeAuto').addEventListener('click', () => elegirModo('AUTO'));
  $('btnModeManual').addEventListener('click', () => elegirModo('MANUAL'));

  $('btnPump').addEventListener('click', () => {
    sendCmd('PUMP');
    toast('Orden de bomba enviada');
  });
  $('btnExitBt').addEventListener('click', () => {
    sendCmd('EXITBT');
    toast('Saliendo del modo Bluetooth → Manual apagado');
  });
  $('btnUpdate').addEventListener('click', () => {
    sendCmd('UPDATE');
    toast('Actualizando firmware desde la nube... el equipo se reiniciará');
  });
  $('msTrack').addEventListener('click', () => {
    const esManual = status ? status.modo === 'MANUAL' : false;
    if (esManual) {
      sendCmd('MODE|AUTO');
      toast('Cambiando a modo automático');
    } else {
      sendCmd('MODE|MANUAL');
      toast('Cambiando a modo manual');
    }
  });

  $('btHint').textContent = navigator.bluetooth
    ? 'Funciona en Chrome o Edge (Android, Windows, macOS).'
    : 'Tu navegador no soporta Bluetooth. Abre esta página en Chrome o Edge.';

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (window.__recargandoSW) return;
      window.__recargandoSW = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('sw.js').then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
  }

  const devGuardado = localStorage.getItem(DEV_KEY);
  if (devGuardado && typeof mqtt !== 'undefined') {
    connectCloud();
  } else if (typeof mqtt !== 'undefined') {
    connectCloud();
    setTimeout(() => {
      if (localStorage.getItem(DEV_KEY)) return;
      const ipGuardada = localStorage.getItem(IP_KEY);
      if (ipGuardada) {
        window.location.href = 'http://' + ipGuardada + '/';
        return;
      }
      if (mqttClient) {
        try { mqttClient.end(true); } catch (e) { /* nada */ }
        mqttClient = null;
      }
      cloudConectado = false;
      showView('view-connect');
      $('btError').textContent = 'No se encontró el equipo en la nube. Conéctate por Bluetooth.';
    }, 9000);
  } else {
    const ipGuardada = localStorage.getItem(IP_KEY);
    if (ipGuardada) {
      showView('view-redirect');
      $('redirSub').textContent = `Abriendo el dashboard del equipo (${ipGuardada})...`;
      redirTimer = setTimeout(() => {
        redirTimer = null;
        window.location.href = 'http://' + ipGuardada + '/';
      }, 400);
    }
  }

  setInterval(() => {
    if (connected && status && (Date.now() - lastStatusAt) > 3000) {
      $('lastUpdate').textContent = 'Sin datos recientes del equipo...';
    }
  }, 1000);
}

document.addEventListener('DOMContentLoaded', init);


