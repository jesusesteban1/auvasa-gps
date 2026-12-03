// ==========================================
// AUVASA GPS 3.0 - MOTOR PRINCIPAL
// CONDUCTOR + PASAJERO + NAVEGACIÓN PEATONAL
// ==========================================

// ==========================================
// MAPA DEL CONDUCTOR
// ==========================================

const map = L.map('map').setView([41.6523, -4.7245], 13);
window.map = map;

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© OpenStreetMap'
}).addTo(map);

// ==========================================
// DATOS GTFS
// ==========================================

let tables = {};
let routes = [];
let trips = [];
let stops = [];
let shapes = [];
let stopTimesByTrip = new Map();
let stopTimesByStop = new Map();
let gps = null;
let watch = null;
let routeLayer = null;
let stopLayer = null;
let busMarker = null;
let activeStops = [];
let stopIndex = 0;
let activeTrip = null;
let announcedStops = new Set();

const $ = id => document.getElementById(id);

// MAPA PASAJERO

let passengerMap = null;
let passengerRouteLayer = null;
let passengerStopLayer = null;

window.passengerMap = null;

let selectedOrigin = null;
let selectedDestination = null;

// ==========================================
// LECTOR CSV
// ==========================================

function csv(content) {
  const lines = content.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.length < 2) return [];

  const parseLine = line => {
    const result = [];
    let value = '';
    let quoted = false;

    for (let i = 0; i < line.length; i++) {
      const c = line[i];

      if (c === '"') {
        if (quoted && line[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = !quoted;
        }
      } else if (c === ',' && !quoted) {
        result.push(value);
        value = '';
      } else {
        value += c;
      }
    }

    result.push(value);
    return result;
  };

  const headers = parseLine(lines.shift());

  return lines.filter(line => line.trim()).map(line => {
    const values = parseLine(line);

    return Object.fromEntries(
      headers.map((header, i) => [header.trim(), values[i] || ''])
    );
  });
}

// ==========================================
// CARGAR GTFS
// ==========================================

async function loadGTFS(zip) {
  tables = {};

  const required = [
    'routes.txt',
    'trips.txt',
    'stops.txt',
    'stop_times.txt'
  ];

  const getFile = name => {
    const files = zip.file(new RegExp('(^|/)' + name + '$', 'i'));
    return files.length ? files[0] : null;
  };

  for (const name of [
    ...required,
    'shapes.txt',
    'calendar.txt',
    'calendar_dates.txt'
  ]) {
    const file = getFile(name);

    if (file) {
      tables[name] = csv(await file.async('text'));
    }
  }

  for (const name of required) {
    if (!tables[name]) {
      throw new Error('Falta el archivo ' + name);
    }
  }

  routes = tables['routes.txt'];
  trips = tables['trips.txt'];
  stops = tables['stops.txt'];
  shapes = tables['shapes.txt'] || [];

  // Crear índices rápidos de horarios
  stopTimesByTrip = new Map();
  stopTimesByStop = new Map();

  tables['stop_times.txt'].forEach(item => {
    if (!stopTimesByTrip.has(item.trip_id)) {
      stopTimesByTrip.set(item.trip_id, []);
    }

    if (!stopTimesByStop.has(item.stop_id)) {
      stopTimesByStop.set(item.stop_id, []);
    }

    stopTimesByTrip.get(item.trip_id).push(item);
    stopTimesByStop.get(item.stop_id).push(item);
  });

  stopTimesByTrip.forEach(items => {
    items.sort((a, b) =>
      Number(a.stop_sequence) - Number(b.stop_sequence)
    );
  });

  const calendars = tables['calendar.txt'] || [];
  const calendarDates = tables['calendar_dates.txt'] || [];

  window.gtfsCalendars = {
    calendars,
    calendarDates
  };

  // Cargar líneas del conductor

  const driverLine = $('line');

  driverLine.innerHTML = '<option value="">Selecciona línea</option>';

  routes.forEach(route => {
    const option = document.createElement('option');
    option.value = route.route_id;
    option.textContent =
      (route.route_short_name || route.route_id) +
      ' — ' + (route.route_long_name || '');

    driverLine.append(option);
  });

  driverLine.disabled = false;

  $('direction').disabled = true;
  $('start').disabled = true;

  // Cargar selectores del pasajero

  populatePassengerSelects();

  $('status').textContent =
    `Datos GTFS cargados: ${routes.length} líneas y ${stops.length} paradas.`;

  $('passengerStatus').textContent =
    `Datos disponibles: ${routes.length} líneas y ${stops.length} paradas.`;
}

// ==========================================
// DESCARGA AUTOMÁTICA
// ==========================================

async function automaticGTFS() {
  $('status').textContent = 'Descargando datos oficiales de AUVASA...';

  try {
    const response = await fetch('data/gtfs.zip', {
      cache: 'no-store'
    });

    if (!response.ok) {
      throw new Error('No se encuentra el archivo GTFS.');
    }

    const blob = await response.blob();

    if (!blob.size) {
      throw new Error('El archivo GTFS está vacío.');
    }

    const zip = await JSZip.loadAsync(blob);
    await loadGTFS(zip);

    console.log('GTFS cargado correctamente.');

  } catch (error) {
    console.error('Error GTFS:', error);

    $('status').textContent =
      'No se pudieron descargar los datos automáticamente. Puedes cargar el ZIP manualmente.';

    $('passengerStatus').textContent =
      'No se han podido cargar los datos. Comprueba la conexión o carga el ZIP desde el modo conductor.';
  }
}

// ==========================================
// CARGA MANUAL
// ==========================================

$('gtfs').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;

  $('status').textContent = 'Leyendo archivo GTFS...';

  try {
    const zip = await JSZip.loadAsync(file);
    await loadGTFS(zip);
  } catch (error) {
    console.error(error);
    $('status').textContent = 'Error al cargar GTFS: ' + error.message;
  }
});

// ==========================================
// UTILIDADES GTFS
// ==========================================

function stopObj(id) {
  return stops.find(stop => stop.stop_id === id);
}

function routeObj(id) {
  return routes.find(route => route.route_id === id);
}

function routeName(id) {
  const route = routeObj(id);
  return route
    ? (route.route_short_name || route.route_id)
    : id;
}

function tripStops(tripId) {
  return stopTimesByTrip.get(tripId) || [];
}

function getDirections(lineId) {
  return [...new Set(
    trips
      .filter(t => t.route_id === lineId)
      .map(t => t.direction_id || '0')
  )].sort();
}

function directionName(value) {
  return value === '0' ? 'Sentido 1' :
         value === '1' ? 'Sentido 2' :
         'Sentido ' + value;
}

function representativeTrip(lineId, directionId) {
  return trips.find(t =>
    t.route_id === lineId &&
    (t.direction_id || '0') === directionId
  );
}

function fillDirections(select, lineId) {
  select.innerHTML = '<option value="">Selecciona un sentido</option>';

  if (!lineId) {
    select.disabled = true;
    return;
  }

  getDirections(lineId).forEach(direction => {
    const option = document.createElement('option');
    option.value = direction;
    option.textContent = directionName(direction);
    select.append(option);
  });

  select.disabled = false;
}

function fillLineSelect(select) {
  select.innerHTML = '<option value="">Selecciona una línea</option>';

  routes.forEach(route => {
    const option = document.createElement('option');
    option.value = route.route_id;
    option.textContent =
      (route.route_short_name || route.route_id) +
      ' — ' + (route.route_long_name || '');

    select.append(option);
  });
}

// ==========================================
// CONDUCTOR: SELECCIÓN DE LÍNEA
// ==========================================

$('line').addEventListener('change', () => {
  const id = $('line').value;
  fillDirections($('direction'), id);

  $('start').disabled = !id || !getDirections(id).length;
});

// ==========================================
// CONDUCTOR: AVISOS POR VOZ
// ==========================================

function announce(message) {
  if (!('speechSynthesis' in window)) return;

  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = 'es-ES';

  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

// ==========================================
// CONDUCTOR: INICIAR GPS
// ==========================================

$('start').onclick = () => {
  const lineId = $('line').value;
  const directionId = $('direction').value;

  const trip = representativeTrip(lineId, directionId);

  if (!trip) {
    $('status').textContent = 'No hay viajes disponibles para este sentido.';
    return;
  }

  if (!navigator.geolocation) {
    $('status').textContent = 'GPS no disponible.';
    return;
  }

  if (watch !== null) {
    navigator.geolocation.clearWatch(watch);
  }

  activeTrip = trip;

  const stopTimes = tripStops(trip.trip_id);

  activeStops = stopTimes
    .map(s => stopObj(s.stop_id))
    .filter(Boolean);

  if (!activeStops.length) {
    $('status').textContent = 'Este viaje no tiene paradas disponibles.';
    return;
  }

  stopIndex = 0;
  announcedStops.clear();
  gps = null;

  draw(trip);

  $('stop').disabled = false;
  $('start').disabled = true;

  $('status').textContent = 'Iniciando navegación GPS...';

  announce('Navegación iniciada. Primera parada: ' + activeStops[0].stop_name);

  watch = navigator.geolocation.watchPosition(
    position => {
      const latitude = position.coords.latitude;
      const longitude = position.coords.longitude;
      const speed = position.coords.speed;

      $('speed').textContent = speed === null
        ? '--'
        : Math.round(speed * 3.6);

      gps = [latitude, longitude];

      if (!busMarker) {
        busMarker = L.circleMarker(gps, {
          radius: 9,
          color: '#087fc1',
          fillColor: '#ffffff',
          fillOpacity: 1,
          weight: 4
        }).addTo(map);
      } else {
        busMarker.setLatLng(gps);
      }

      map.panTo(gps);
      updateNext();
    },

    error => {
      $('status').textContent = 'Error GPS: ' + error.message;
    },

    {
      enableHighAccuracy: true,
      maximumAge: 2000,
      timeout: 15000
    }
  );

  $('status').textContent = 'Navegación GPS activa. Sigue el recorrido resaltado.';
};

// ==========================================
// CONDUCTOR: DIBUJAR RECORRIDO
// ==========================================

function draw(trip) {
  if (routeLayer) map.removeLayer(routeLayer);
  if (stopLayer) map.removeLayer(stopLayer);

  const points = shapes
    .filter(s => s.shape_id === trip.shape_id)
    .sort((a, b) =>
      Number(a.shape_pt_sequence) - Number(b.shape_pt_sequence)
    )
    .map(s => [
      Number(s.shape_pt_lat),
      Number(s.shape_pt_lon)
    ])
    .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));

  if (points.length) {
    routeLayer = L.polyline(points, {
      color: '#087fc1',
      weight: 6,
      opacity: 0.85
    }).addTo(map);

    map.fitBounds(routeLayer.getBounds(), { padding: [25, 25] });
  }

  stopLayer = L.layerGroup().addTo(map);

  activeStops.forEach((stop, index) => {
    L.circleMarker([
      Number(stop.stop_lat),
      Number(stop.stop_lon)
    ], {
      radius: 6,
      color: '#10253f',
      fillColor: '#ffffff',
      fillOpacity: 1
    })
    .addTo(stopLayer)
    .bindTooltip((index + 1) + '. ' + stop.stop_name);
  });

  if (!points.length && activeStops.length) {
    map.fitBounds(activeStops.map(s => [
      Number(s.stop_lat),
      Number(s.stop_lon)
    ]), { padding: [25, 25] });
  }
}

// ==========================================
// CONDUCTOR: PRÓXIMA PARADA
// ==========================================

function updateNext() {
  if (!gps || !activeStops.length) return;

  const stop = activeStops[stopIndex];
  if (!stop) return;

  const distance = map.distance(gps, [
    Number(stop.stop_lat),
    Number(stop.stop_lon)
  ]);

  if (distance < 35 && !announcedStops.has(stopIndex)) {
    announcedStops.add(stopIndex);
    announce('Parada: ' + stop.stop_name);

    if (stopIndex < activeStops.length - 1) {
      stopIndex++;
      announce('Próxima parada: ' + activeStops[stopIndex].stop_name);
    } else {
      $('nextstop').textContent = 'Final de recorrido';
      $('distance').textContent = 'Última parada alcanzada';
      announce('Fin del recorrido');
      return;
    }
  }

  const nextStop = activeStops[stopIndex];

  const nextDistance = map.distance(gps, [
    Number(nextStop.stop_lat),
    Number(nextStop.stop_lon)
  ]);

  $('nextstop').textContent = nextStop.stop_name;

  $('distance').textContent = nextDistance < 100
    ? 'Parada próxima'
    : `Aproximadamente ${Math.round(nextDistance)} metros`;
}

// ==========================================
// CONDUCTOR: FINALIZAR
// ==========================================

$('stop').onclick = () => {
  if (watch !== null) {
    navigator.geolocation.clearWatch(watch);
  }

  watch = null;
  gps = null;
  activeTrip = null;

  $('stop').disabled = true;
  $('start').disabled = !$('line').value;

  $('status').textContent = 'Navegación finalizada.';
  $('speed').textContent = '--';
  $('nextstop').textContent = 'Selecciona línea y sentido';
  $('distance').textContent = 'La navegación GPS aún no está activa';

  announce('Navegación finalizada');
};

// ==========================================
// PASAJERO: SELECTORES
// ==========================================

function populatePassengerSelects() {
  fillLineSelect($('passengerMapLine'));
  fillLineSelect($('passengerLine'));
  fillLineSelect($('timetableLine'));
}

// ==========================================
// PASAJERO: CAMBIO DE PANTALLA
// ==========================================

function passengerView(view) {
  document.querySelectorAll('.passenger-view').forEach(section => {
    section.hidden = true;
  });

  if (view === 'menu') {
    document.querySelector('.passenger-options').hidden = false;
    document.querySelector('.passenger-heading').hidden = false;
    $('passengerStatus').hidden = false;
    return;
  }

  document.querySelector('.passenger-options').hidden = true;
  document.querySelector('.passenger-heading').hidden = true;
  $('passengerStatus').hidden = true;

  const section = $('view-' + view);
  if (section) section.hidden = false;

  if (view === 'map') {
    setTimeout(() => {
      initPassengerMap();
      if (passengerMap) passengerMap.invalidateSize();
      drawPassengerMap($('passengerMapLine').value);
    }, 200);
  }
}

window.passengerView = passengerView;

// ==========================================
// PASAJERO: MAPA GENERAL
// ==========================================

function initPassengerMap() {
  if (passengerMap) return;

  passengerMap = L.map('passengerMap').setView([41.6523, -4.7245], 13);
  window.passengerMap = passengerMap;

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap'
  }).addTo(passengerMap);

  passengerRouteLayer = L.layerGroup().addTo(passengerMap);
  passengerStopLayer = L.layerGroup().addTo(passengerMap);
}

function drawPassengerMap(selectedLine) {
  if (!passengerMap || !routes.length) return;

  passengerRouteLayer.clearLayers();
  passengerStopLayer.clearLayers();

  const usedShapes = new Set();
  const bounds = [];

  trips.forEach(trip => {
    if (selectedLine && trip.route_id !== selectedLine) return;
    if (!trip.shape_id || usedShapes.has(trip.shape_id)) return;

    usedShapes.add(trip.shape_id);

    const points = shapes
      .filter(s => s.shape_id === trip.shape_id)
      .sort((a, b) =>
        Number(a.shape_pt_sequence) - Number(b.shape_pt_sequence)
      )
      .map(s => [
        Number(s.shape_pt_lat),
        Number(s.shape_pt_lon)
      ])
      .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));

    if (points.length) {
      const route = routeObj(trip.route_id);
      const color = route && route.route_color
        ? '#' + route.route_color
        : '#087fc1';

      L.polyline(points, {
        color,
        weight: selectedLine ? 6 : 3,
        opacity: selectedLine ? 0.9 : 0.55
      })
      .bindPopup('Línea ' + routeName(trip.route_id))
      .addTo(passengerRouteLayer);

      bounds.push(...points);
    }
  });

  // Si no existen shapes, se dibujan recorridos con paradas

  if (!bounds.length) {
    const seen = new Set();

    trips.forEach(trip => {
      if (selectedLine && trip.route_id !== selectedLine) return;

      const points = tripStops(trip.trip_id)
        .map(item => stopObj(item.stop_id))
        .filter(stop => stop && stop.stop_lat && stop.stop_lon)
        .map(stop => [
          Number(stop.stop_lat),
          Number(stop.stop_lon)
        ]);

      const key = trip.route_id + '-' + (trip.direction_id || '0');

      if (seen.has(key) || points.length < 2) return;
      seen.add(key);

      L.polyline(points, {
        color: '#087fc1',
        weight: 4,
        opacity: 0.7
      }).addTo(passengerRouteLayer);

      bounds.push(...points);
    });
  }

  stops.forEach(stop => {
    if (!stop.stop_lat || !stop.stop_lon) return;

    L.circleMarker([
      Number(stop.stop_lat),
      Number(stop.stop_lon)
    ], {
      radius: 3,
      color: '#087fc1',
      fillColor: '#ffffff',
      fillOpacity: 0.9,
      weight: 1
    })
    .bindPopup(stop.stop_name)
    .addTo(passengerStopLayer);
  });

  if (bounds.length) {
    passengerMap.fitBounds(bounds, { padding: [25, 25] });
  }
}

function drawJourneyOnMap(journey) {
  if (!passengerMap || !journey || !journey.legs.length) return;

  passengerRouteLayer.clearLayers();
  passengerStopLayer.clearLayers();

  const colors = ['#087fc1', '#e58a22', '#8b5cf6'];
  const bounds = [];

  journey.legs.forEach((leg, index) => {
    let points = [];

    if (leg.trip.shape_id) {
      points = shapes
        .filter(s => s.shape_id === leg.trip.shape_id)
        .sort((a, b) =>
          Number(a.shape_pt_sequence) - Number(b.shape_pt_sequence)
        )
        .map(s => [
          Number(s.shape_pt_lat),
          Number(s.shape_pt_lon)
        ])
        .filter(p =>
          Number.isFinite(p[0]) && Number.isFinite(p[1])
        );
    }

    if (points.length < 2) {
      points = tripStops(leg.trip.trip_id)
        .map(item => stopObj(item.stop_id))
        .filter(stop => stop && stop.stop_lat && stop.stop_lon)
        .map(stop => [
          Number(stop.stop_lat),
          Number(stop.stop_lon)
        ]);
    }

    if (points.length >= 2) {
      L.polyline(points, {
        color: colors[index % colors.length],
        weight: 7,
        opacity: 0.9
      })
      .bindPopup('Línea ' + routeName(leg.trip.route_id))
      .addTo(passengerRouteLayer);

      bounds.push(...points);
    }

    tripStops(leg.trip.trip_id).forEach(item => {
      const stop = stopObj(item.stop_id);
      if (!stop || !stop.stop_lat || !stop.stop_lon) return;

      L.circleMarker([
        Number(stop.stop_lat),
        Number(stop.stop_lon)
      ], {
        radius: 4,
        color: colors[index % colors.length],
        fillColor: '#ffffff',
        fillOpacity: 1,
        weight: 2
      })
      .bindPopup(stop.stop_name)
      .addTo(passengerStopLayer);
    });
  });

  const firstLeg = journey.legs[0];
  const lastLeg = journey.legs[journey.legs.length - 1];

  const origin = stopObj(firstLeg.origin.stop_id);
  const destination = stopObj(lastLeg.destination.stop_id);

  if (origin && origin.stop_lat && origin.stop_lon) {
    L.circleMarker([
      Number(origin.stop_lat),
      Number(origin.stop_lon)
    ], {
      radius: 9,
      color: '#15803d',
      fillColor: '#22c55e',
      fillOpacity: 1,
      weight: 3
    })
    .bindPopup('Origen: ' + origin.stop_name)
    .addTo(passengerStopLayer);
  }

  if (destination && destination.stop_lat && destination.stop_lon) {
    L.circleMarker([
      Number(destination.stop_lat),
      Number(destination.stop_lon)
    ], {
      radius: 9,
      color: '#b91c1c',
      fillColor: '#ef4444',
      fillOpacity: 1,
      weight: 3
    })
    .bindPopup('Destino: ' + destination.stop_name)
    .addTo(passengerStopLayer);
  }

  journey.legs.slice(0, -1).forEach(leg => {
    const transfer = stopObj(leg.destination.stop_id);
    if (!transfer || !transfer.stop_lat || !transfer.stop_lon) return;

    L.circleMarker([
      Number(transfer.stop_lat),
      Number(transfer.stop_lon)
    ], {
      radius: 8,
      color: '#c27803',
      fillColor: '#f59e0b',
      fillOpacity: 1,
      weight: 3
    })
    .bindPopup('Transbordo: ' + transfer.stop_name)
    .addTo(passengerStopLayer);
  });

  if (bounds.length) {
    passengerMap.fitBounds(bounds, { padding: [35, 35] });
  } else if (origin) {
    passengerMap.setView([
      Number(origin.stop_lat),
      Number(origin.stop_lon)
    ], 14);
  }
}

$('passengerMapLine').addEventListener('change', e => {
  drawPassengerMap(e.target.value);
});

// ==========================================
// PASAJERO: BUSCADOR DE LÍNEAS
// ==========================================

$('passengerLine').addEventListener('change', () => {
  const lineId = $('passengerLine').value;

  fillDirections($('passengerDirection'), lineId);

  $('lineDetails').textContent =
    lineId ? 'Selecciona un sentido para consultar el recorrido.' :
    'Selecciona una línea para ver sus detalles.';
});

$('passengerDirection').addEventListener('change', () => {
  const lineId = $('passengerLine').value;
  const directionId = $('passengerDirection').value;

  const trip = representativeTrip(lineId, directionId);

  if (!trip) return;

  const route = routeObj(lineId);
  const items = tripStops(trip.trip_id);

  $('lineDetails').replaceChildren();

  const heading = document.createElement('strong');
  heading.textContent = 'Línea ' + routeName(lineId);

  const description = document.createElement('p');
  description.textContent =
    (route?.route_long_name || '') + ' · ' + directionName(directionId);

  $('lineDetails').append(heading, description);

  const list = document.createElement('ol');

  items.forEach(item => {
    const stop = stopObj(item.stop_id);
    if (!stop) return;

    const li = document.createElement('li');
    li.textContent = stop.stop_name;
    list.append(li);
  });

  $('lineDetails').append(list);
});

// ==========================================
// PASAJERO: BUSCADOR DE PARADAS
// ==========================================

function searchStops(query) {
  const text = query.trim().toLocaleLowerCase('es');

  if (text.length < 2) return [];

  return stops
    .filter(stop =>
      (stop.stop_name || '').toLocaleLowerCase('es').includes(text)
    )
    .slice(0, 15);
}

function routesAtStop(stopId) {
  const routeIds = new Set();

  tables['stop_times.txt']
    .filter(item => item.stop_id === stopId)
    .forEach(item => {
      const trip = trips.find(t => t.trip_id === item.trip_id);
      if (trip) routeIds.add(trip.route_id);
    });

  return [...routeIds];
}

function showStopResults(container, query, onSelect) {
  container.replaceChildren();

  const matches = searchStops(query);

  if (!query.trim()) {
    container.textContent = 'Escribe el nombre de una parada.';
    return;
  }

  if (!matches.length) {
    container.textContent = 'No se han encontrado paradas.';
    return;
  }

  matches.forEach(stop => {
    const item = document.createElement('div');
    item.className = 'result-item';

    const title = document.createElement('strong');
    title.textContent = stop.stop_name;

    const detail = document.createElement('small');
    detail.textContent = 'Consulta las líneas disponibles';

    const button = document.createElement('button');
    button.textContent = 'Ver parada';
    button.onclick = () => onSelect(stop);

    item.append(title, detail, button);
    container.append(item);
  });
}

$('stopSearch').addEventListener('input', () => {
  showStopResults($('stopResults'), $('stopSearch').value, stop => {
    const lines = routesAtStop(stop.stop_id);

    $('stopResults').replaceChildren();

    const title = document.createElement('h3');
    title.textContent = stop.stop_name;

    const description = document.createElement('p');
    description.textContent = lines.length
      ? 'Líneas que pasan por esta parada:'
      : 'No se han encontrado líneas asociadas.';

    const list = document.createElement('p');
    list.textContent = lines.map(routeName).join(', ');

    $('stopResults').append(title, description, list);

    if (passengerMap && stop.stop_lat && stop.stop_lon) {
      passengerMap.setView([
        Number(stop.stop_lat),
        Number(stop.stop_lon)
      ], 17);
    }
  });
});

// ==========================================
// PASAJERO: HORARIOS
// ==========================================

$('timetableLine').addEventListener('change', () => {
  fillDirections($('timetableDirection'), $('timetableLine').value);

  $('timetableStop').innerHTML =
    '<option value="">Selecciona una parada</option>';

  $('timetableStop').disabled = true;
  $('timetableResults').textContent = 'Selecciona un sentido.';
});

$('timetableDirection').addEventListener('change', () => {
  const lineId = $('timetableLine').value;
  const directionId = $('timetableDirection').value;

  const trip = representativeTrip(lineId, directionId);

  $('timetableStop').innerHTML =
    '<option value="">Selecciona una parada</option>';

  if (!trip) return;

  tripStops(trip.trip_id).forEach(item => {
    const stop = stopObj(item.stop_id);
    if (!stop) return;

    const option = document.createElement('option');
    option.value = stop.stop_id;
    option.textContent = stop.stop_name;
    $('timetableStop').append(option);
  });

  $('timetableStop').disabled = false;
  $('timetableResults').textContent = 'Selecciona una parada.';
});

function formatTime(time) {
  if (!time) return '--:--';

  const parts = time.split(':');
  if (parts.length < 2) return time;

  return parts[0].padStart(2, '0') + ':' +
    parts[1].padStart(2, '0');
}

$('timetableStop').addEventListener('change', () => {
  const lineId = $('timetableLine').value;
  const directionId = $('timetableDirection').value;
  const stopId = $('timetableStop').value;

  if (!stopId) return;

  const departures = [];

  trips
    .filter(t =>
      t.route_id === lineId &&
      (t.direction_id || '0') === directionId
    )
    .forEach(trip => {
      const item = tables['stop_times.txt'].find(s =>
        s.trip_id === trip.trip_id &&
        s.stop_id === stopId
      );

      if (item && item.departure_time) {
        departures.push({
          time: item.departure_time,
          tripId: trip.trip_id
        });
      }
    });

  departures.sort((a, b) =>
    a.time.localeCompare(b.time)
  );

  $('timetableResults').replaceChildren();

  const heading = document.createElement('strong');
  heading.textContent = 'Salidas programadas';

  const note = document.createElement('p');
  note.textContent =
    'Horarios publicados en GTFS. Pueden variar según el día de servicio.';

  $('timetableResults').append(heading, note);

  if (!departures.length) {
    $('timetableResults').append('No hay salidas disponibles para esta selección.');
    return;
  }

  const list = document.createElement('div');

  departures.forEach(departure => {
    const item = document.createElement('div');
    item.className = 'result-item';
    item.textContent = formatTime(departure.time);
    list.append(item);
  });

  $('timetableResults').append(list);
});
// ==========================================
// PLANIFICADOR: CALENDARIO DE SERVICIO
// ==========================================

function getActiveServiceIds(date = new Date()) {
  const calendars = window.gtfsCalendars?.calendars || [];
  const exceptions = window.gtfsCalendars?.calendarDates || [];

  if (!calendars.length && !exceptions.length) {
    return null;
  }

  const dateKey =
    date.getFullYear() +
    String(date.getMonth() + 1).padStart(2, '0') +
    String(date.getDate()).padStart(2, '0');

  const weekdays = [
    'sunday',
    'monday',
    'tuesday',
    'wednesday',
    'thursday',
    'friday',
    'saturday'
  ];

  const weekday = weekdays[date.getDay()];
  const active = new Set();

  calendars.forEach(calendar => {
    if (
      dateKey >= calendar.start_date &&
      dateKey <= calendar.end_date &&
      calendar[weekday] === '1'
    ) {
      active.add(calendar.service_id);
    }
  });

  exceptions
    .filter(item => item.date === dateKey)
    .forEach(item => {
      if (item.exception_type === '1') {
        active.add(item.service_id);
      } else if (item.exception_type === '2') {
        active.delete(item.service_id);
      }
    });

  return active;
}

function isTripServiceActive(trip, activeServices) {
  if (activeServices === null) return true;
  return activeServices.has(trip.service_id);
}

function timeToSeconds(time) {
  if (!time) return null;

  const parts = time.split(':').map(Number);

  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) {
    return null;
  }

  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

// ==========================================
// PASAJERO: PLANIFICADOR
// ==========================================

function setupPlannerSearch(inputId, resultsId, type) {
  $(inputId).addEventListener('input', () => {
    showStopResults($(resultsId), $(inputId).value, stop => {
      if (type === 'origin') {
        selectedOrigin = stop;
        $(inputId).value = stop.stop_name;
      } else {
        selectedDestination = stop;
        $(inputId).value = stop.stop_name;
      }

      $(resultsId).replaceChildren();

      const selected = document.createElement('div');
      selected.className = 'result-item';
      selected.textContent = 'Seleccionado: ' + stop.stop_name;
      $(resultsId).append(selected);
    });
  });
}

setupPlannerSearch('originSearch', 'originResults', 'origin');
setupPlannerSearch('destinationSearch', 'destinationResults', 'destination');

// ==========================================
// MOTOR DE RUTAS Y TRANSBORDOS
// ==========================================

function getJourneyLeg(departureItem, destinationId) {
  const trip = trips.find(t => t.trip_id === departureItem.trip_id);

  if (!trip) return null;

  const items = tripStops(trip.trip_id);
  const startIndex = items.indexOf(departureItem);

  if (startIndex === -1) return null;

  const endIndex = items.findIndex((item, index) =>
    index > startIndex && item.stop_id === destinationId
  );

  if (endIndex === -1) return null;

  return {
    trip,
    items,
    startIndex,
    endIndex,
    origin: items[startIndex],
    destination: items[endIndex]
  };
}

function getDeparturesAtStop(stopId, earliestSeconds, activeServices) {
  return (stopTimesByStop.get(stopId) || [])
    .filter(item => {
      const departure = timeToSeconds(item.departure_time);

      if (departure === null || departure < earliestSeconds) {
        return false;
      }

      const trip = trips.find(t => t.trip_id === item.trip_id);

      if (!trip) return false;

      return isTripServiceActive(trip, activeServices);
    })
    .sort((a, b) =>
      timeToSeconds(a.departure_time) -
      timeToSeconds(b.departure_time)
    );
}

function searchJourneys(originId, destinationId) {
  const now = new Date();

  const currentSeconds =
    now.getHours() * 3600 +
    now.getMinutes() * 60 +
    now.getSeconds();

  const activeServices = getActiveServiceIds(now);
  const minimumTransfer = 5 * 60;
  const results = [];

  const tripById = new Map(
    trips.map(trip => [trip.trip_id, trip])
  );

  const departuresByStop = new Map();

  stopTimesByStop.forEach((items, stopId) => {
    const valid = items.filter(item => {
      const trip = tripById.get(item.trip_id);

      return trip &&
        isTripServiceActive(trip, activeServices) &&
        timeToSeconds(item.departure_time) !== null;
    });

    valid.sort((a, b) =>
      timeToSeconds(a.departure_time) -
      timeToSeconds(b.departure_time)
    );

    departuresByStop.set(stopId, valid);
  });

  function departuresAfter(stopId, seconds, limit) {
    const items = departuresByStop.get(stopId) || [];

    let low = 0;
    let high = items.length;

    while (low < high) {
      const middle = Math.floor((low + high) / 2);

      if (
        timeToSeconds(items[middle].departure_time) < seconds
      ) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    return items.slice(low, low + limit);
  }

  function makeLeg(trip, items, startIndex, endIndex) {
    return {
      trip,
      items,
      startIndex,
      endIndex,
      origin: items[startIndex],
      destination: items[endIndex]
    };
  }

  function addResult(legs) {
    if (results.length >= 60) return;

    const key = legs.map(leg => leg.trip.trip_id).join('-');

    if (results.some(result => result.key === key)) return;

    results.push({ key, legs });
  }

  const firstDepartures = departuresAfter(
    originId,
    currentSeconds,
    20
  );

  for (const firstDeparture of firstDepartures) {
    const firstTrip = tripById.get(firstDeparture.trip_id);
    if (!firstTrip) continue;

    const firstItems = tripStops(firstTrip.trip_id);
    const firstIndex = firstItems.indexOf(firstDeparture);

    if (firstIndex < 0) continue;

    for (let i = firstIndex + 1; i < firstItems.length; i++) {
      const transferItem = firstItems[i];

      if (transferItem.stop_id === destinationId) {
        addResult([
          makeLeg(firstTrip, firstItems, firstIndex, i)
        ]);
        continue;
      }

      const firstArrival = timeToSeconds(
        transferItem.arrival_time
      );

      if (firstArrival === null) continue;

      const secondDepartures = departuresAfter(
        transferItem.stop_id,
        firstArrival + minimumTransfer,
        6
      );

      for (const secondDeparture of secondDepartures) {
        if (secondDeparture.trip_id === firstTrip.trip_id) {
          continue;
        }

        const secondTrip = tripById.get(secondDeparture.trip_id);
        if (!secondTrip) continue;

        const secondItems = tripStops(secondTrip.trip_id);
        const secondIndex = secondItems.indexOf(secondDeparture);

        if (secondIndex < 0) continue;

        for (let j = secondIndex + 1; j < secondItems.length; j++) {
          const secondTransfer = secondItems[j];

          if (secondTransfer.stop_id === destinationId) {
            addResult([
              makeLeg(firstTrip, firstItems, firstIndex, i),
              makeLeg(secondTrip, secondItems, secondIndex, j)
            ]);
            continue;
          }

          const secondArrival = timeToSeconds(
            secondTransfer.arrival_time
          );

          if (secondArrival === null) continue;

          const thirdDepartures = departuresAfter(
            secondTransfer.stop_id,
            secondArrival + minimumTransfer,
            4
          );

          for (const thirdDeparture of thirdDepartures) {
            if (
              thirdDeparture.trip_id === firstTrip.trip_id ||
              thirdDeparture.trip_id === secondTrip.trip_id
            ) {
              continue;
            }

            const thirdTrip = tripById.get(thirdDeparture.trip_id);
            if (!thirdTrip) continue;

            const thirdItems = tripStops(thirdTrip.trip_id);
            const thirdIndex = thirdItems.indexOf(thirdDeparture);

            if (thirdIndex < 0) continue;

            const destinationIndex = thirdItems.findIndex(
              (item, index) =>
                index > thirdIndex &&
                item.stop_id === destinationId
            );

            if (destinationIndex < 0) continue;

            addResult([
              makeLeg(firstTrip, firstItems, firstIndex, i),
              makeLeg(secondTrip, secondItems, secondIndex, j),
              makeLeg(
                thirdTrip,
                thirdItems,
                thirdIndex,
                destinationIndex
              )
            ]);
          }

          if (results.length >= 60) break;
        }

        if (results.length >= 60) break;
      }

      if (results.length >= 60) break;
    }

    if (results.length >= 60) break;
  }

  return results;
}

// ==========================================
// MOSTRAR RESULTADOS DEL PLANIFICADOR
// ==========================================

$('planJourney').addEventListener('click', () => {
  const output = $('journeyResults');
  output.replaceChildren();

  if (!selectedOrigin || !selectedDestination) {
    output.textContent =
      'Selecciona un origen y un destino de las sugerencias.';
    return;
  }

  if (selectedOrigin.stop_id === selectedDestination.stop_id) {
    output.textContent =
      'El origen y el destino son la misma parada.';
    return;
  }

  output.textContent = 'Buscando las mejores combinaciones...';

  setTimeout(() => {
    const journeys = searchJourneys(
      selectedOrigin.stop_id,
      selectedDestination.stop_id
    );

    output.replaceChildren();

    const heading = document.createElement('strong');
    heading.textContent = 'Resultados de tu búsqueda';
    output.append(heading);

    if (!journeys.length) {
      const message = document.createElement('p');
      message.textContent =
        'No se han encontrado combinaciones para el horario actual.';
      output.append(message);
      return;
    }

    journeys.forEach(journey => {
      const firstLeg = journey.legs[0];
      const lastLeg = journey.legs[journey.legs.length - 1];

      journey.startSeconds = timeToSeconds(
        firstLeg.origin.departure_time
      );

      journey.endSeconds = timeToSeconds(
        lastLeg.destination.arrival_time
      );

      if (journey.endSeconds < journey.startSeconds) {
        journey.endSeconds += 24 * 60 * 60;
      }

      journey.duration =
        journey.endSeconds - journey.startSeconds;
    });

    journeys.sort((a, b) => a.duration - b.duration);

    journeys.slice(0, 10).forEach((journey, index) => {
      const card = document.createElement('div');
      card.className = 'result-item';
      card.style.cursor = 'pointer';
      card.title = 'Pulsa para ver este recorrido en el mapa';

      card.addEventListener('click', () => {
        currentJourney = journey;

        passengerView('map');

        setTimeout(() => {
          drawJourneyOnMap(currentJourney);
          passengerMap.invalidateSize();
        }, 300);

        const navigationPanel = $('passengerNavigation');

        if (navigationPanel) {
          navigationPanel.hidden = false;
        }

        $('navigationStep').textContent =
          'Recorrido seleccionado. Pulsa Activar seguimiento GPS cuando estés preparado.';
      });

      const title = document.createElement('strong');
      title.textContent = index === 0
        ? 'Opción más rápida'
        : 'Alternativa ' + (index + 1);

      card.append(title);

      const firstLeg = journey.legs[0];
      const lastLeg = journey.legs[journey.legs.length - 1];

      const summary = document.createElement('p');
      summary.textContent =
        'Salida: ' + formatTime(firstLeg.origin.departure_time) +
        ' · Llegada: ' + formatTime(lastLeg.destination.arrival_time);

      card.append(summary);

      const duration = document.createElement('p');
      duration.textContent =
        'Duración total: ' +
        Math.round(journey.duration / 60) + ' minutos';

      card.append(duration);

      journey.legs.forEach((leg, legIndex) => {
        const detail = document.createElement('p');

        detail.textContent =
          'Autobús: Línea ' + routeName(leg.trip.route_id) +
          ' · ' + directionName(leg.trip.direction_id || '0') +
          ' · ' + formatTime(leg.origin.departure_time) +
          ' → ' + formatTime(leg.destination.arrival_time);

        card.append(detail);

        if (legIndex < journey.legs.length - 1) {
          const nextLeg = journey.legs[legIndex + 1];

          const transferStop =
            stopObj(leg.destination.stop_id)?.stop_name ||
            'la parada';

          const arrivalSeconds = timeToSeconds(
            leg.destination.arrival_time
          );

          let departureSeconds = timeToSeconds(
            nextLeg.origin.departure_time
          );

          if (departureSeconds < arrivalSeconds) {
            departureSeconds += 24 * 60 * 60;
          }

          const waitMinutes = Math.round(
            (departureSeconds - arrivalSeconds) / 60
          );

          const transfer = document.createElement('small');
          transfer.textContent =
            'Transbordo en: ' + transferStop;

          card.append(transfer);

          const waiting = document.createElement('small');
          waiting.textContent =
            'Espera para el siguiente autobús: ' +
            waitMinutes + ' minutos';

          card.append(waiting);
        }
      });

      const changes = document.createElement('p');
      changes.textContent =
        journey.legs.length === 1
          ? 'Transbordos: 0 (viaje directo)'
          : 'Transbordos: ' + (journey.legs.length - 1);

      card.append(changes);
      output.append(card);
    });
  }, 50);
});

// ==========================================
// INCIDENCIAS
// ==========================================

$('alertsResults').textContent =
  'El apartado está preparado para mostrar avisos oficiales. Todavía no hay una fuente de incidencias conectada.';
// ==========================================
// AUVASA GPS 4.2 - NAVEGACIÓN PASAJEROS
// GPS + RUTAS PEATONALES + TRANSBORDOS
// ==========================================

let passengerNavigationActive = false;
let passengerNavigationWatch = null;
let passengerNavigationJourney = null;
let passengerNavigationStep = 0;
let passengerNavigationStopIndex = 0;
let passengerWaitingForTransfer = false;
let passengerNavigationPhase = 'inactive';
let currentJourney = null;

let announcedPassengerStops = new Set();
let passengerPositionMarker = null;
let passengerWalkingLayer = null;
let passengerWalkingTargetKey = null;
let passengerWalkingRequestId = 0;
let passengerWalkingInstructions = [];
let passengerWalkingInstructionIndex = 0;
let passengerWalkingTarget = null;
let passengerLastPosition = null;
let passengerOriginalNextButtonText = null;

// Servicio público de rutas peatonales Valhalla
const PEDESTRIAN_ROUTING_URL =
  'https://valhalla1.openstreetmap.de/route';

// ==========================================
// VOZ DEL PASAJERO
// ==========================================

function passengerSpeak(message) {
  if (!('speechSynthesis' in window)) return;

  speechSynthesis.cancel();

  const speech = new SpeechSynthesisUtterance(message);
  speech.lang = 'es-ES';
  speech.rate = 0.95;

  speechSynthesis.speak(speech);
}

// ==========================================
// DISTANCIA GPS
// ==========================================

function passengerDistance(lat1, lon1, lat2, lon2) {
  const earthRadius = 6371000;
  const radians = degrees => degrees * Math.PI / 180;

  const dLat = radians(lat2 - lat1);
  const dLon = radians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(lat1)) *
    Math.cos(radians(lat2)) *
    Math.sin(dLon / 2) ** 2;

  return earthRadius * 2 * Math.atan2(
    Math.sqrt(a),
    Math.sqrt(1 - a)
  );
}

// ==========================================
// DECODIFICAR POLILÍNEA VALHALLA
// ==========================================

function decodeValhallaPolyline(encoded, precision = 6) {
  const coordinates = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let byte;

    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);

    const deltaLat =
      result & 1 ? ~(result >> 1) : result >> 1;

    lat += deltaLat;

    result = 0;
    shift = 0;

    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);

    const deltaLon =
      result & 1 ? ~(result >> 1) : result >> 1;

    lon += deltaLon;

    coordinates.push([
      lat / Math.pow(10, precision),
      lon / Math.pow(10, precision)
    ]);
  }

  return coordinates;
}

// ==========================================
// LIMPIAR RUTA PEATONAL
// ==========================================

function clearPassengerWalkingRoute() {
  if (passengerWalkingLayer && passengerMap) {
    passengerMap.removeLayer(passengerWalkingLayer);
  }

  passengerWalkingLayer = null;
  passengerWalkingInstructions = [];
  passengerWalkingInstructionIndex = 0;
  passengerWalkingTargetKey = null;
  passengerWalkingTarget = null;
}

// ==========================================
// SOLICITAR RUTA PEATONAL
// ==========================================

async function calculatePassengerWalkingRoute(
  latitude,
  longitude,
  destinationStop
) {
  if (
    !destinationStop ||
    !destinationStop.stop_lat ||
    !destinationStop.stop_lon
  ) {
    return;
  }

  if (!passengerMap) {
    initPassengerMap();
  }

  const destinationLat = Number(destinationStop.stop_lat);
  const destinationLon = Number(destinationStop.stop_lon);

  const targetKey =
    destinationStop.stop_id ||
    destinationLat + ',' + destinationLon;

  // Evitar solicitar repetidamente la misma ruta
  if (passengerWalkingTargetKey === targetKey) {
    return;
  }

  passengerWalkingTargetKey = targetKey;
  passengerWalkingTarget = destinationStop;

  const requestId = ++passengerWalkingRequestId;

  $('navigationDetails').textContent =
    'Calculando ruta a pie hasta ' +
    destinationStop.stop_name + '...';

  const requestBody = {
    locations: [
      {
        lat: latitude,
        lon: longitude
      },
      {
        lat: destinationLat,
        lon: destinationLon
      }
    ],
    costing: 'pedestrian',
    units: 'kilometers',
    language: 'es-ES',
    directions_options: {
      units: 'kilometers'
    }
  };

  try {
    const response = await fetch(PEDESTRIAN_ROUTING_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    });

    if (!response.ok) {
      throw new Error('El servicio de rutas no está disponible.');
    }

    const data = await response.json();

    if (requestId !== passengerWalkingRequestId) {
      return;
    }

    const leg = data.trip?.legs?.[0];

    if (!leg || !leg.shape) {
      throw new Error('No se ha podido calcular el recorrido peatonal.');
    }

    const points = decodeValhallaPolyline(leg.shape, 6);

    if (!points.length) {
      throw new Error('La ruta peatonal no contiene coordenadas.');
    }

    if (passengerWalkingLayer && passengerMap) {
      passengerMap.removeLayer(passengerWalkingLayer);
    }

    passengerWalkingLayer = L.polyline(points, {
      color: '#16a34a',
      weight: 6,
      opacity: 0.95,
      dashArray: '10, 7'
    }).addTo(passengerMap);

    passengerMap.fitBounds(
      passengerWalkingLayer.getBounds(),
      { padding: [40, 40] }
    );

    passengerWalkingInstructions =
      (leg.maneuvers || []).map(maneuver => ({
        instruction: maneuver.instruction || 'Continúa por esta calle.',
        distance: Number(maneuver.length || 0) * 1000,
        time: Number(maneuver.time || 0)
      }));

    passengerWalkingInstructionIndex = 0;

    const summary = data.trip.summary || {};
    const distanceMeters = Math.round(
      Number(summary.length || 0) * 1000
    );

    const minutes = Math.max(
      1,
      Math.round(Number(summary.time || 0) / 60)
    );

    $('navigationDetails').textContent =
      'A pie: ' + distanceMeters + ' metros · ' +
      minutes + ' minutos aproximadamente. ' +
      'Destino: ' + destinationStop.stop_name;

    showPassengerWalkingInstruction();

    console.log(
      'Ruta peatonal calculada:',
      passengerWalkingInstructions
    );

  } catch (error) {
    console.error('Error de ruta peatonal:', error);

    if (requestId !== passengerWalkingRequestId) {
      return;
    }

    $('navigationDetails').textContent =
      'No se ha podido calcular la ruta por calles. ' +
      'Se muestra la distancia GPS hasta la parada.';

    passengerWalkingInstructions = [];
    passengerWalkingInstructionIndex = 0;

    // Dibujar una línea orientativa si falla el servicio
    if (passengerWalkingLayer && passengerMap) {
      passengerMap.removeLayer(passengerWalkingLayer);
    }

    passengerWalkingLayer = L.polyline([
      [latitude, longitude],
      [destinationLat, destinationLon]
    ], {
      color: '#d97706',
      weight: 4,
      opacity: 0.8,
      dashArray: '6, 8'
    }).addTo(passengerMap);
  }
}

// ==========================================
// MOSTRAR INDICACIÓN PEATONAL
// ==========================================

function showPassengerWalkingInstruction() {
  if (!passengerWalkingInstructions.length) return;

  const instruction =
    passengerWalkingInstructions[
      passengerWalkingInstructionIndex
    ];

  if (!instruction) return;

  const message =
    'A pie: ' + instruction.instruction;

  $('navigationStep').textContent = message;

  $('navigationDetails').textContent =
    'Indicaciones peatonales · ' +
    Math.round(instruction.distance) +
    ' metros en este tramo.';

  passengerSpeak(message);
}

// ==========================================
// INICIAR NAVEGACIÓN
// ==========================================

function startPassengerNavigation() {
  if (!currentJourney || !currentJourney.legs.length) {
    alert('Primero selecciona un recorrido.');
    return;
  }

  if (!navigator.geolocation) {
    alert('Tu dispositivo no permite utilizar GPS.');
    return;
  }

  if (passengerNavigationWatch !== null) {
    navigator.geolocation.clearWatch(
      passengerNavigationWatch
    );
  }

  passengerNavigationJourney = currentJourney;
  passengerNavigationStep = 0;

  const firstLeg = passengerNavigationJourney.legs[0];

  passengerNavigationStopIndex = firstLeg.startIndex;

  passengerWaitingForTransfer = false;
  passengerNavigationActive = true;
  passengerNavigationPhase = 'walkingToStop';

  announcedPassengerStops.clear();

  clearPassengerWalkingRoute();

  $('passengerNavigation').hidden = false;

  const nextButton = $('nextNavigationStep');

  if (nextButton) {
    passengerOriginalNextButtonText = nextButton.textContent;
    nextButton.textContent = 'Ya he llegado / He subido';
  }

  const origin = stopObj(firstLeg.origin.stop_id);

  if (!origin) {
    alert('No se encuentra la parada de origen.');
    stopPassengerNavigation();
    return;
  }

  $('navigationStep').textContent =
    'Primero vamos a ir andando hasta la parada ' +
    origin.stop_name + '.';

  $('navigationDetails').textContent =
    'Obteniendo tu ubicación GPS...';

  passengerSpeak(
    'Vamos a caminar hasta la parada ' +
    origin.stop_name
  );

  activatePassengerGPS();

  if (passengerMap) {
    setTimeout(() => passengerMap.invalidateSize(), 300);
  }
}

// ==========================================
// MOSTRAR ETAPA DE AUTOBÚS
// ==========================================

function showPassengerNavigationStep() {
  if (!passengerNavigationJourney) return;

  const legs = passengerNavigationJourney.legs;

  if (passengerNavigationStep >= legs.length) {
    finishPassengerNavigation();
    return;
  }

  const leg = legs[passengerNavigationStep];

  const origin = stopObj(leg.origin.stop_id);
  const destination = stopObj(leg.destination.stop_id);

  const line = routeName(leg.trip.route_id);
  const direction = directionName(
    leg.trip.direction_id || '0'
  );

  const message =
    'Etapa ' + (passengerNavigationStep + 1) +
    ' de ' + legs.length + '. ' +
    'Coge la línea ' + line +
    ' en ' + (origin ? origin.stop_name : 'tu parada') +
    '. Dirección ' + direction +
    '. Baja en ' +
    (destination ? destination.stop_name : 'tu destino') + '.';

  $('navigationStep').textContent = message;

  $('navigationDetails').textContent =
    'Salida: ' + formatTime(leg.origin.departure_time) +
    ' · Llegada: ' + formatTime(leg.destination.arrival_time);

  passengerSpeak(message);
}

// ==========================================
// CONFIRMAR LLEGADA A LA PARADA DE ORIGEN
// ==========================================

function passengerArrivedAtBoardingStop() {
  const leg =
    passengerNavigationJourney.legs[
      passengerNavigationStep
    ];

  const origin = stopObj(leg.origin.stop_id);

  passengerNavigationPhase = 'waitingToBoard';

  clearPassengerWalkingRoute();

  const message =
    'Has llegado a ' +
    (origin ? origin.stop_name : 'la parada') +
    '. Busca la línea ' +
    routeName(leg.trip.route_id) +
    '. Cuando subas al autobús, pulsa el botón para continuar.';

  $('navigationStep').textContent = message;

  $('navigationDetails').textContent =
    'Estás en la parada de origen. Esperando confirmación de subida.';

  passengerSpeak(message);
}

// ==========================================
// LLEGADA A UNA PARADA DEL RECORRIDO
// ==========================================

function passengerReachedStop(stop) {
  const leg =
    passengerNavigationJourney.legs[
      passengerNavigationStep
    ];

  if (!leg) return;

  if (passengerNavigationStopIndex < leg.endIndex) {
    passengerNavigationStopIndex++;

    const nextItem =
      leg.items[passengerNavigationStopIndex];

    const nextStop = stopObj(nextItem.stop_id);

    if (nextStop) {
      const message =
        'Próxima parada: ' + nextStop.stop_name;

      $('navigationStep').textContent = message;
      passengerSpeak(message);
    }

    return;
  }

  // Llegada al destino final del viaje
  if (
    passengerNavigationStep ===
    passengerNavigationJourney.legs.length - 1
  ) {
    finishPassengerNavigation();
    return;
  }

  // Llegada al punto de transbordo
  passengerWaitingForTransfer = true;
  passengerNavigationPhase = 'walkingToTransfer';

  const nextLeg =
    passengerNavigationJourney.legs[
      passengerNavigationStep + 1
    ];

  const nextStop = stopObj(nextLeg.origin.stop_id);

  const message =
    'Has llegado al punto de transbordo. ' +
    'Ahora debes dirigirte a la parada de la línea ' +
    routeName(nextLeg.trip.route_id) + '.';

  $('navigationStep').textContent = message;

  $('navigationDetails').textContent =
    'Calculando recorrido a pie hasta la siguiente parada...';

  passengerSpeak(message);

  if (nextStop) {
    passengerWalkingTargetKey = null;

    if (passengerLastPosition) {
      calculatePassengerWalkingRoute(
        passengerLastPosition.lat,
        passengerLastPosition.lon,
        nextStop
      );
    }
  }
}

// ==========================================
// BOTÓN: CONFIRMAR LLEGADA O SUBIDA
// ==========================================

function nextPassengerNavigationStep() {
  if (!passengerNavigationActive) return;

  // Ya hemos llegado a la parada de origen
  if (passengerNavigationPhase === 'waitingToBoard') {
    passengerNavigationPhase = 'riding';

    const leg =
      passengerNavigationJourney.legs[
        passengerNavigationStep
      ];

    passengerNavigationStopIndex = leg.startIndex + 1;

    const message =
      'Viaje iniciado. Línea ' +
      routeName(leg.trip.route_id) +
      '. Próxima parada: ' +
      (stopObj(leg.items[passengerNavigationStopIndex]?.stop_id)?.stop_name ||
        'siguiente parada') + '.';

    $('navigationStep').textContent = message;

    $('navigationDetails').textContent =
      'Seguimiento GPS del autobús activo.';

    passengerSpeak(message);
    return;
  }

  // Hemos llegado a la parada de transbordo
  if (passengerNavigationPhase === 'waitingForTransferBoarding') {
    passengerNavigationStep++;

    const nextLeg =
      passengerNavigationJourney.legs[
        passengerNavigationStep
      ];

    if (!nextLeg) {
      finishPassengerNavigation();
      return;
    }

    passengerNavigationStopIndex = nextLeg.startIndex + 1;

    passengerWaitingForTransfer = false;
    passengerNavigationPhase = 'riding';

    clearPassengerWalkingRoute();

    showPassengerNavigationStep();
    return;
  }

  if (passengerNavigationPhase === 'walkingToTransfer') {
    $('navigationDetails').textContent =
      'Sigue las indicaciones a pie hasta la parada del siguiente autobús.';
    return;
  }

  $('navigationDetails').textContent =
    'Sigue el recorrido. Te avisaremos al acercarte a la siguiente parada.';
}

// ==========================================
// DETECTAR LLEGADA A PARADA PEATONAL
// ==========================================

function checkPassengerWalkingArrival(lat, lon, targetStop) {
  if (!targetStop) return;

  const distance = passengerDistance(
    lat,
    lon,
    Number(targetStop.stop_lat),
    Number(targetStop.stop_lon)
  );

  if (distance > 35) return;

  if (passengerNavigationPhase === 'walkingToStop') {
    passengerArrivedAtBoardingStop();
    return;
  }

  if (passengerNavigationPhase === 'walkingToTransfer') {
    passengerNavigationPhase = 'waitingForTransferBoarding';
    passengerWaitingForTransfer = true;

    clearPassengerWalkingRoute();

    const message =
      'Has llegado a la parada del transbordo. ' +
      'Busca la línea ' +
      routeName(
        passengerNavigationJourney.legs[
          passengerNavigationStep + 1
        ].trip.route_id
      ) +
      ' y pulsa Siguiente etapa cuando hayas subido.';

    $('navigationStep').textContent = message;

    $('navigationDetails').textContent =
      'Parada de transbordo alcanzada.';

    passengerSpeak(message);

    const button = $('nextNavigationStep');

    if (button) {
      button.textContent = 'Siguiente etapa';
    }
  }
}

// ==========================================
// FINALIZAR VIAJE
// ==========================================

function finishPassengerNavigation() {
  passengerNavigationActive = false;
  passengerNavigationPhase = 'finished';
  passengerWaitingForTransfer = false;

  if (passengerNavigationWatch !== null) {
    navigator.geolocation.clearWatch(
      passengerNavigationWatch
    );

    passengerNavigationWatch = null;
  }

  clearPassengerWalkingRoute();

  const message =
    'Has llegado a tu destino. Fin del recorrido.';

  $('navigationStep').textContent = message;

  $('navigationDetails').textContent =
    'Viaje completado correctamente.';

  passengerSpeak(message);

  const button = $('nextNavigationStep');

  if (button && passengerOriginalNextButtonText) {
    button.textContent = passengerOriginalNextButtonText;
  }
}

// ==========================================
// DETENER NAVEGACIÓN
// ==========================================

function stopPassengerNavigation() {
  passengerNavigationActive = false;
  passengerNavigationPhase = 'inactive';
  passengerWaitingForTransfer = false;

  if (passengerNavigationWatch !== null) {
    navigator.geolocation.clearWatch(
      passengerNavigationWatch
    );

    passengerNavigationWatch = null;
  }

  clearPassengerWalkingRoute();

  if ('speechSynthesis' in window) {
    speechSynthesis.cancel();
  }

  $('navigationStep').textContent =
    'Navegación detenida.';

  $('navigationDetails').textContent =
    'Puedes seleccionar otro recorrido.';

  const button = $('nextNavigationStep');

  if (button && passengerOriginalNextButtonText) {
    button.textContent = passengerOriginalNextButtonText;
  }
}

// ==========================================
// GPS DEL PASAJERO
// ==========================================

function activatePassengerGPS() {
  if (!navigator.geolocation) return;

  passengerNavigationWatch =
    navigator.geolocation.watchPosition(

      position => {
        const lat = position.coords.latitude;
        const lon = position.coords.longitude;

        passengerLastPosition = { lat, lon };

        console.log('GPS pasajero:', lat, lon);

        // Actualizar marcador de posición
        if (passengerMap) {
          const currentPosition = [lat, lon];

          if (!passengerPositionMarker) {
            passengerPositionMarker =
              L.circleMarker(currentPosition, {
                radius: 9,
                color: '#087fc1',
                fillColor: '#ffffff',
                fillOpacity: 1,
                weight: 4
              }).addTo(passengerMap);

          } else {
            passengerPositionMarker.setLatLng(currentPosition);
          }

          passengerMap.panTo(currentPosition);
        }

        if (
          !passengerNavigationActive ||
          !passengerNavigationJourney
        ) {
          return;
        }

        // FASE 1: CAMINAR HASTA LA PARADA DE ORIGEN
        if (
          passengerNavigationPhase === 'walkingToStop'
        ) {
          const firstLeg =
            passengerNavigationJourney.legs[0];

          const origin = stopObj(firstLeg.origin.stop_id);

          if (!origin) return;

          const distance = passengerDistance(
            lat,
            lon,
            Number(origin.stop_lat),
            Number(origin.stop_lon)
          );

          $('navigationDetails').textContent =
            'Distancia a la parada: ' +
            Math.round(distance) + ' metros.';

          if (!passengerWalkingTargetKey) {
            calculatePassengerWalkingRoute(
              lat,
              lon,
              origin
            );
          }

          checkPassengerWalkingArrival(lat, lon, origin);
          return;
        }

        // FASE 2: CAMINAR ENTRE PARADAS DE TRANSBORDO
        if (
          passengerNavigationPhase === 'walkingToTransfer'
        ) {
          const nextLeg =
            passengerNavigationJourney.legs[
              passengerNavigationStep + 1
            ];

          if (!nextLeg) return;

          const transferStop = stopObj(nextLeg.origin.stop_id);

          if (!transferStop) return;

          const distance = passengerDistance(
            lat,
            lon,
            Number(transferStop.stop_lat),
            Number(transferStop.stop_lon)
          );

          $('navigationDetails').textContent =
            'Caminando al transbordo: ' +
            Math.round(distance) + ' metros.';

          if (!passengerWalkingTargetKey) {
            calculatePassengerWalkingRoute(
              lat,
              lon,
              transferStop
            );
          }

          checkPassengerWalkingArrival(
            lat,
            lon,
            transferStop
          );

          return;
        }

        // FASES DE ESPERA: NO AVANZAR PARADAS
        if (
          passengerNavigationPhase === 'waitingToBoard' ||
          passengerNavigationPhase === 'waitingForTransferBoarding'
        ) {
          return;
        }

        // FASE 3: SEGUIMIENTO DURANTE EL AUTOBÚS
        if (passengerNavigationPhase !== 'riding') {
          return;
        }

        const leg =
          passengerNavigationJourney.legs[
            passengerNavigationStep
          ];

        if (!leg) return;

        const item =
          leg.items[passengerNavigationStopIndex];

        if (!item) return;

        const stop = stopObj(item.stop_id);

        if (!stop || !stop.stop_lat || !stop.stop_lon) {
          return;
        }

        const distance = passengerDistance(
          lat,
          lon,
          Number(stop.stop_lat),
          Number(stop.stop_lon)
        );

        $('navigationDetails').textContent =
          'Próxima parada: ' + stop.stop_name +
          ' · Distancia: ' + Math.round(distance) + ' metros';

        const stopKey =
          passengerNavigationStep + '-' +
          passengerNavigationStopIndex + '-' +
          stop.stop_id;

        if (
          distance <= 200 &&
          !announcedPassengerStops.has(stopKey)
        ) {
          announcedPassengerStops.add(stopKey);

          passengerSpeak(
            'Atención. Próxima parada: ' +
            stop.stop_name +
            '. Prepárate para bajar.'
          );
        }

        if (distance <= 50) {
          passengerReachedStop(stop);
        }
      },

      error => {
        console.error('Error GPS pasajero:', error);

        $('navigationDetails').textContent =
          'No se ha podido obtener la posición GPS: ' +
          error.message;
      },

      {
        enableHighAccuracy: true,
        maximumAge: 2000,
        timeout: 15000
      }
    );
}

// ==========================================
// CONECTAR BOTONES DE NAVEGACIÓN
// ==========================================

$('startPassengerGPS').addEventListener(
  'click',
  startPassengerNavigation
);

$('nextNavigationStep').addEventListener(
  'click',
  nextPassengerNavigationStep
);

$('stopPassengerNavigation').addEventListener(
  'click',
  stopPassengerNavigation
);

// ==========================================
// SERVICE WORKER
// ==========================================

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .catch(error => console.error(
        'Error registrando Service Worker:', error
      ));
  });
}

// ==========================================
// INICIO
// ==========================================

automaticGTFS();
