
// ==========================================
// AUVASA GPS 4.1 - NAVEGACIÓN PASAJEROS
// GPS + PARADAS INTERMEDIAS + TRANSBORDOS
// ==========================================

let passengerNavigationActive = false;
let passengerNavigationWatch = null;
let passengerNavigationJourney = null;
let passengerNavigationStep = 0;
let passengerNavigationStopIndex = 0;
let currentJourney = null;

let announcedPassengerStops = new Set();

// ==========================================
// DISTANCIA GPS
// ==========================================

function passengerDistance(lat1, lon1, lat2, lon2) {
  const earthRadius = 6371000;
  const toRadians = degrees => degrees * Math.PI / 180;

  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
    Math.cos(toRadians(lat2)) *
    Math.sin(dLon / 2) *
    Math.sin(dLon / 2);

  const c = 2 * Math.atan2(
    Math.sqrt(a),
    Math.sqrt(1 - a)
  );

  return earthRadius * c;
}

// ==========================================
// AVISOS POR VOZ DEL PASAJERO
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

  passengerNavigationJourney = currentJourney;
  passengerNavigationStep = 0;
  passengerNavigationActive = true;
  announcedPassengerStops.clear();

  const firstLeg = passengerNavigationJourney.legs[0];

  passengerNavigationStopIndex = firstLeg.startIndex + 1;

  $('passengerNavigation').hidden = false;

  showPassengerNavigationStep();
  activatePassengerGPS();

  if (passengerMap) {
    setTimeout(() => {
      passengerMap.invalidateSize();
    }, 300);
  }
}

// ==========================================
// MOSTRAR INSTRUCCIONES DE CADA ETAPA
// ==========================================

function showPassengerNavigationStep() {
  if (!passengerNavigationJourney) return;

  const legs = passengerNavigationJourney.legs;

  if (passengerNavigationStep >= legs.length) {
    $('navigationStep').textContent =
      'Has llegado a tu destino. Fin del recorrido.';

    passengerSpeak(
      'Has llegado a tu destino. Fin del recorrido.'
    );

    stopPassengerNavigation();
    return;
  }

  const leg = legs[passengerNavigationStep];

  const line = routeName(leg.trip.route_id);
  const direction = directionName(
    leg.trip.direction_id || '0'
  );

  const origin = stopObj(leg.origin.stop_id);
  const destination = stopObj(leg.destination.stop_id);

  let message =
    'Etapa ' + (passengerNavigationStep + 1) +
    ' de ' + legs.length + '. ' +
    'Coge la línea ' + line +
    ' en ' + (origin ? origin.stop_name : 'tu parada de origen') +
    '. Dirección ' + direction +
    '. Baja en ' +
    (destination ? destination.stop_name : 'tu destino') + '.';

  if (passengerNavigationStep < legs.length - 1) {
    message +=
      ' Después tendrás que hacer transbordo para coger la siguiente línea.';
  } else {
    message += ' Esta es tu última línea.';
  }

  $('navigationStep').textContent = message;

  $('navigationDetails').textContent =
    'Salida: ' + formatTime(leg.origin.departure_time) +
    ' · Llegada: ' + formatTime(leg.destination.arrival_time);

  passengerSpeak(message);
}

// ==========================================
// AVANZAR A LA SIGUIENTE ETAPA
// ==========================================

function advancePassengerLeg() {
  if (!passengerNavigationActive) return;

  passengerNavigationStep++;

  if (
    passengerNavigationStep >=
    passengerNavigationJourney.legs.length
  ) {
    $('navigationStep').textContent =
      'Has llegado a tu destino. Fin del recorrido.';

    passengerSpeak(
      'Has llegado a tu destino. Fin del recorrido.'
    );

    stopPassengerNavigation();
    return;
  }

  const nextLeg =
    passengerNavigationJourney.legs[passengerNavigationStep];

  passengerNavigationStopIndex = nextLeg.startIndex + 1;

  const transferMessage =
    'Has llegado a la parada de transbordo. ' +
    'Ahora debes coger la línea ' +
    routeName(nextLeg.trip.route_id) +
    '.';

  $('navigationStep').textContent = transferMessage;

  passengerSpeak(transferMessage);

  setTimeout(() => {
    if (passengerNavigationActive) {
      showPassengerNavigationStep();
    }
  }, 3500);
}

// ==========================================
// SIGUIENTE PASO MANUAL
// ==========================================

function nextPassengerNavigationStep() {
  if (!passengerNavigationActive) return;

  advancePassengerLeg();
}

// ==========================================
// FINALIZAR NAVEGACIÓN
// ==========================================

function stopPassengerNavigation() {
  passengerNavigationActive = false;

  if (passengerNavigationWatch !== null) {
    navigator.geolocation.clearWatch(
      passengerNavigationWatch
    );

    passengerNavigationWatch = null;
  }

  if ('speechSynthesis' in window) {
    speechSynthesis.cancel();
  }

  const panel = $('navigationStep');

  if (panel) {
    panel.textContent = 'Viaje finalizado.';
  }

  const details = $('navigationDetails');

  if (details) {
    details.textContent = '';
  }

  console.log('Navegación de pasajero finalizada.');
}

// ==========================================
// GPS DEL PASAJERO
// ==========================================

function activatePassengerGPS() {
  if (!navigator.geolocation) {
    alert('Tu dispositivo no permite utilizar GPS.');
    return;
  }

  if (passengerNavigationWatch !== null) {
    navigator.geolocation.clearWatch(
      passengerNavigationWatch
    );
  }

  passengerNavigationWatch = navigator.geolocation.watchPosition(
    position => {
      const lat = position.coords.latitude;
      const lon = position.coords.longitude;

      console.log('Posición GPS pasajero:', lat, lon);

      // Centrar mapa en la posición actual
      if (passengerMap) {
        passengerMap.setView([lat, lon], 16);
      }

      if (
        !passengerNavigationActive ||
        !passengerNavigationJourney
      ) {
        return;
      }

      const leg =
        passengerNavigationJourney.legs[passengerNavigationStep];

      if (!leg) return;

      // Obtener la siguiente parada del tramo actual
      const nextItem = leg.items[passengerNavigationStopIndex];

      if (!nextItem) return;

      const nextStop = stopObj(nextItem.stop_id);

      if (
        !nextStop ||
        !nextStop.stop_lat ||
        !nextStop.stop_lon
      ) {
        return;
      }

      const distance = passengerDistance(
        lat,
        lon,
        Number(nextStop.stop_lat),
        Number(nextStop.stop_lon)
      );

      const details = $('navigationDetails');

      if (details) {
        details.textContent =
          'Próxima parada: ' + nextStop.stop_name +
          ' · Distancia: ' + Math.round(distance) + ' metros';
      }

      console.log(
        'Distancia a la siguiente parada:',
        Math.round(distance),
        'metros'
      );

      // Aviso al acercarse a 200 metros
      if (
        distance <= 200 &&
        !announcedPassengerStops.has(nextStop.stop_id)
      ) {
        announcedPassengerStops.add(nextStop.stop_id);

        passengerSpeak(
          'Atención. Próxima parada: ' +
          nextStop.stop_name +
          '. Prepárate para bajar.'
        );
      }

      // Comprobar llegada a la parada
      if (distance <= 50) {

        // Si es una parada intermedia, avanzar dentro del mismo autobús
        if (
          passengerNavigationStopIndex <
          leg.endIndex
        ) {
          passengerNavigationStopIndex++;

          const followingItem =
            leg.items[passengerNavigationStopIndex];

          const followingStop = followingItem
            ? stopObj(followingItem.stop_id)
            : null;

          if (followingStop) {
            passengerSpeak(
              'Has llegado a ' + nextStop.stop_name +
              '. Próxima parada: ' +
              followingStop.stop_name + '.'
            );
          }

          return;
        }

        // Si es el final del tramo y hay otro autobús,
        // avanzar automáticamente al siguiente tramo
        if (
          passengerNavigationStep <
          passengerNavigationJourney.legs.length - 1
        ) {
          passengerSpeak(
            'Has llegado a la parada de transbordo: ' +
            nextStop.stop_name + '.'
          );

          advancePassengerLeg();
          return;
        }

        // Si es el destino final, terminar
        $('navigationStep').textContent =
          'Has llegado a tu destino: ' +
          nextStop.stop_name + '.';

        passengerSpeak(
          'Has llegado a tu destino. ' +
          nextStop.stop_name + '. Fin del recorrido.'
        );

        stopPassengerNavigation();
      }
    },

    error => {
      console.error('Error GPS pasajero:', error);

      alert(
        'No se ha podido obtener la posición GPS. ' +
        'Comprueba los permisos de ubicación.'
      );
    },

    {
      enableHighAccuracy: true,
      maximumAge: 3000,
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
