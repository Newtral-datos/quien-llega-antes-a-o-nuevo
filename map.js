// Quién llega antes al Año Nuevo. El eje de todo es `t`: minutos de diferencia
// entre la medianoche de cada ciudad y la de España (negativo = antes que
// España). Lo calcula el notebook sobre el 1 de enero, no sobre la fecha de
// hoy, porque en enero el hemisferio sur está en horario de verano.
// El mapa electoral del que sale este proyecto está en `_29n-original/`.

const esOscuro = window.matchMedia("(prefers-color-scheme: dark)").matches;
const BASEMAP_URL = esOscuro
  ? "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
  : "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}";

// Madrid no está entre las 100 mayores, así que la referencia se pinta aparte.
const MADRID = [-3.7038, 40.4168];

// Menta corporativa = ya está en el año nuevo; grafito = aún no. Son los dos
// únicos estados del mapa, así que son los dos únicos colores que hay.
// En rgba() y no en hex con alfa: el parser de MapLibre lo acepta sin dudas.
const MENTA = "#01f3b3";
const AUN_NO = esOscuro ? "rgba(255,255,255,0.22)" : "rgba(73,73,73,0.28)";
const BORDE_AUN_NO = esOscuro ? "rgba(255,255,255,0.35)" : "rgba(73,73,73,0.45)";
const BORDE_YA = esOscuro ? "rgba(0,0,0,0.55)" : "rgba(11,46,37,0.65)";
const TRANSPARENTE = "rgba(0,0,0,0)";

// El paso del slider y de la animación. 15 minutos porque hay husos a :30 y a
// :45 (India, Irán, Nepal) y con pasos de una hora se saltarían.
const PASO = 15;
// Milisegundos por paso. "Normal" recorre las 17 horas del barrido en unos 15
// segundos, que da tiempo a leer los nombres según van entrando.
const VELOCIDADES = { lenta: 420, normal: 220, rapida: 100 };
// Cuánto sigue marcada como "recién llegada" una ciudad, en minutos de reloj.
// Es lo que dibuja el frente de la ola al avanzar.
const VENTANA = 45;

// En móvil la ventana es estrecha y la tarjeta del tiempo se come el tercio de
// abajo: con el zoom de escritorio solo cabe un trozo del mapa y la ola entra y
// sale de cuadro. Se calcula el zoom al que el ancho del mundo (512 px de
// tesela × 2^z) cabe justo en la pantalla, que en un móvil normal sale negativo.
const esMovil = window.matchMedia("(max-width: 560px)").matches;
const ZOOM_MUNDO = Math.log2(window.innerWidth / 512);
const ZOOM_INICIAL = esMovil ? Math.max(-1, Math.min(1.4, ZOOM_MUNDO)) : 1.4;
const ZOOM_MINIMO = esMovil ? ZOOM_INICIAL - 0.3 : 1;

let meta = null;
let t = 0;
let velocidad = "normal";
let cronometro = null;

const $ = (id) => document.getElementById(id);

// --- formato ---------------------------------------------------------------

// `t` en minutos -> hora peninsular. t = 0 es la medianoche de España, así que
// los negativos caen en el 31 de diciembre.
function reloj(min) {
  const delDia = ((min % 1440) + 1440) % 1440;
  const hh = String(Math.floor(delDia / 60)).padStart(2, "0");
  const mm = String(delDia % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

const dia = (min) => (min < 0 ? "31 dic" : "1 ene");

// Duración en horas y minutos. Hay husos a :30 y a :45 (India, Irán, Nepal),
// así que "5,5 h" no vale: se escribe "5 h 30 min".
function duracion(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// En móvil la lista se corta a tres nombres y el resto va en un recuento. A las
// 17:00 entran 22 ciudades de golpe: enteras son seis líneas de rótulo, y la
// tarjeta crece justo en el momento en que más mapa hay que ver.
const TOPE_NOMBRES = esMovil ? 3 : Infinity;

const lista = (nombres) => {
  if (nombres.length > TOPE_NOMBRES) {
    const restantes = nombres.length - TOPE_NOMBRES;
    return `${nombres.slice(0, TOPE_NOMBRES).join(", ")} y ${restantes} más`;
  }
  return nombres.length <= 2
    ? nombres.join(" y ")
    : `${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]}`;
};

// --- estado del reloj --------------------------------------------------------

// Cuántas ciudades han entrado ya en el año nuevo en el instante `t`.
const cuantas = (hasta) =>
  meta.instantes.reduce((n, i) => (i.t <= hasta ? n + i.ciudades.length : n), 0);

// Las que entran dentro de la ventana que marca el frente de la ola. Si no hay
// ninguna, se enseña la próxima: así el rótulo nunca se queda en blanco
// mientras el reloj cruza un hueco de tres horas sin ciudades.
function rotulo(hasta) {
  const recientes = meta.instantes.filter((i) => i.t <= hasta && i.t > hasta - VENTANA);
  if (recientes.length) {
    const nombres = recientes.flatMap((i) => i.ciudades);
    return `<strong>Entra${nombres.length > 1 ? "n" : ""} en ${meta.anio}:</strong> ${lista(nombres)}`;
  }
  const siguiente = meta.instantes.find((i) => i.t > hasta);
  if (!siguiente) return `<strong>Las ${meta.total} ciudades ya están en ${meta.anio}.</strong>`;
  return `Siguiente, a las ${reloj(siguiente.t)}: ${lista(siguiente.ciudades)}`;
}

// --- la noche ----------------------------------------------------------------
// El terminador: la frontera real entre el día y la noche en el instante que
// marca el reloj. Es lo que enseña el paso de las horas, porque la sombra barre
// el mapa de este a oeste justo por delante de la ola del año nuevo (las dos
// van siguiendo al Sol). La posición solar se calcula con las fórmulas de bajo
// orden del Astronomical Almanac: para una sombra a escala mundial sobra, el
// error es de minutos de arco.

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

// Instante UTC, en milisegundos, correspondiente al minuto `t` del barrido.
const instanteUTC = (min) => Date.parse(meta.medianoche_utc) + min * 60000;

// Día juliano a partir del tiempo Unix en milisegundos.
const juliano = (ms) => ms / 86400000 + 2440587.5;

// Posición del Sol: ascensión recta (alpha) y declinación (delta), en grados.
function posicionSolar(ms) {
  const n = juliano(ms) - 2451545.0;
  // Longitud media, anomalía media y longitud eclíptica aparente.
  const L = (280.46 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const obl = (23.439 - 0.0000004 * n) * RAD;

  const delta = Math.asin(Math.sin(obl) * Math.sin(lambda)) * DEG;
  // atan2 y no atan: así el cuadrante sale solo y no hay que corregirlo a mano.
  const alpha = Math.atan2(Math.cos(obl) * Math.sin(lambda), Math.cos(lambda)) * DEG;
  return { alpha, delta };
}

// Tiempo sidéreo medio de Greenwich, en horas.
const gmst = (ms) => (18.697374558 + 24.06570982441908 * (juliano(ms) - 2451545.0)) % 24;

// El polígono de la noche. Para cada meridiano, la latitud donde el Sol está
// justo en el horizonte; el casquete que queda a oscuras es el del hemisferio
// contrario al que apunta la declinación (en enero, el norte).
function poligonoNoche(min) {
  const ms = instanteUTC(min);
  const sol = posicionSolar(ms);
  const gst = gmst(ms);
  const tanDec = Math.tan(sol.delta * RAD);

  const borde = [];
  for (let lng = -180; lng <= 180; lng += 1) {
    const ha = (gst + lng / 15) * 15 - sol.alpha; // ángulo horario, en grados
    const lat = Math.atan(-Math.cos(ha * RAD) / tanDec) * DEG;
    // Mercator no llega a los polos: por encima de 85,05° la proyección se va
    // al infinito, así que el borde se recorta ahí.
    borde.push([lng, Math.max(-85.05, Math.min(85.05, lat))]);
  }

  const polo = sol.delta < 0 ? 85.05 : -85.05;
  return {
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: [[[-180, polo], ...borde, [180, polo], [-180, polo]]],
    },
  };
}

// --- el eje ------------------------------------------------------------------

const pct = (min) => ((min - meta.tmin) / (meta.tmax - meta.tmin)) * 100;

// Una marca por instante de llegada, con la altura según cuántas ciudades
// entran en él: el propio eje enseña dónde está el atasco (22 ciudades a las
// 17:00) y dónde los huecos de tres horas sin nadie. La raíz cuadrada evita
// que ese pico aplaste visualmente a los instantes de una sola ciudad.
function dibujarEje() {
  const maximo = Math.max(...meta.instantes.map((i) => i.ciudades.length));
  const marcas = meta.instantes
    .map((i) => {
      // En móvil el eje es más bajo (ver style.css), así que las marcas se
      // escalan con él: si no, el pico se sale de su caja.
      const base = esMovil ? 3.5 : 5;
      const escala = esMovil ? 7.5 : 13;
      const alto = base + escala * Math.sqrt(i.ciudades.length / maximo);
      return `<span class="eje__marca" style="left:${pct(i.t)}%;height:${alto.toFixed(1)}px"
                data-t="${i.t}"></span>`;
    })
    .join("");

  // La medianoche de España: la referencia desde la que se lee todo el mapa.
  const espana = `<span class="eje__espana" style="left:${pct(0)}%">
      <span class="eje__espana-texto">España</span></span>`;

  $("eje-marcas").innerHTML = marcas + espana;
  $("eje-inicio").textContent = reloj(meta.tmin);
  $("eje-fin").textContent = reloj(meta.tmax);
}

// --- pintado -----------------------------------------------------------------

function aplicar(map) {
  const yaEs = ["<=", ["get", "t"], t];

  map.getSource("noche").setData(poligonoNoche(t));

  map.setPaintProperty("ciudades-punto", "circle-color", ["case", yaEs, MENTA, AUN_NO]);
  map.setPaintProperty("ciudades-punto", "circle-stroke-color", [
    "case",
    yaEs,
    BORDE_YA,
    BORDE_AUN_NO,
  ]);
  map.setFilter("ciudades-frente", [
    "all",
    ["<=", ["get", "t"], t],
    [">", ["get", "t"], t - VENTANA],
  ]);

  // España se enciende exactamente a t = 0, que es el sentido de tomarla como
  // referencia: antes de ese momento el mapa enseña a quién le ha llegado ya
  // mientras aquí todavía es 31 de diciembre.
  const esAqui = t >= 0;
  map.setPaintProperty("espana-punto", "circle-color", esAqui ? MENTA : TRANSPARENTE);

  const llegadas = cuantas(t);
  $("reloj-dia").textContent = dia(t);
  $("reloj-hora").textContent = reloj(t);
  $("contador").innerHTML = `<strong>${llegadas}</strong><span>de ${meta.total} ya en ${meta.anio}</span>`;
  $("rotulo").innerHTML = rotulo(t);

  const slider = $("slider");
  slider.value = String(t);
  slider.setAttribute("aria-valuetext", `${reloj(t)} del ${dia(t)}, ${llegadas} ciudades en ${meta.anio}`);
  // El relleno de la pista hasta el pulgar se pinta en CSS con este porcentaje.
  document.querySelector(".eje").style.setProperty("--avance", `${pct(t)}%`);
  // Las marcas ya alcanzadas se encienden con el mismo menta de los puntos.
  for (const m of $("eje-marcas").children) {
    if (m.dataset.t !== undefined) m.classList.toggle("is-pasada", Number(m.dataset.t) <= t);
  }
}

// --- animación ---------------------------------------------------------------

function parar() {
  clearInterval(cronometro);
  cronometro = null;
  const b = $("play");
  b.firstElementChild.textContent = "▶";
  b.setAttribute("aria-label", "Reproducir");
}

function reproducir(map) {
  // Volver a darle al play al final reinicia en vez de no hacer nada.
  if (t >= meta.tmax) t = meta.tmin;
  clearInterval(cronometro);
  const b = $("play");
  b.firstElementChild.textContent = "❚❚";
  b.setAttribute("aria-label", "Pausar");

  cronometro = setInterval(() => {
    t = Math.min(meta.tmax, t + PASO);
    aplicar(map);
    if (t >= meta.tmax) parar();
  }, VELOCIDADES[velocidad]);
}

function controles(map) {
  const slider = $("slider");
  slider.min = String(meta.tmin);
  slider.max = String(meta.tmax);
  slider.step = String(PASO);
  slider.value = String(t);

  slider.addEventListener("input", () => {
    parar(); // arrastrar manda sobre la animación
    t = Number(slider.value);
    aplicar(map);
  });

  $("play").addEventListener("click", () => {
    cronometro ? parar() : reproducir(map);
  });

  for (const b of document.querySelectorAll(".vel-btn")) {
    b.addEventListener("click", () => {
      velocidad = b.dataset.vel;
      for (const otro of document.querySelectorAll(".vel-btn")) {
        otro.classList.toggle("is-active", otro === b);
      }
      // Cambiar de velocidad sin estar reproduciendo no arranca la animación:
      // deja elegida la marcha para cuando se le dé al play.
      if (cronometro) reproducir(map);
    });
  }
}

// --- tarjetas -----------------------------------------------------------------

const POPUP_OPTIONS = { closeButton: true, maxWidth: "228px", className: "ficha" };

// En qué puesto entra esta ciudad: cuántas han entrado ya cuando le toca. Es la
// cifra que contesta a la pregunta del mapa ("¿quién llega antes?"), así que va
// en la ficha y no un dato de población que aquí no pinta nada.
function puesto(min) {
  const antes = cuantas(min - 1);
  const empatan = meta.instantes.find((i) => i.t === min).ciudades.length;
  if (empatan > 1) return `de la ${antes + 1}.ª a la ${antes + empatan}.ª`;
  return `${antes + 1}.ª`;
}

// Comparación con España, que es el eje de lectura de todo el mapa.
function respectoAEspana(min) {
  if (min === 0) return "a la vez que España";
  return `${duracion(Math.abs(min))} ${min < 0 ? "antes" : "después"} que España`;
}

function popupHtml(p) {
  const min = Number(p.t);
  // `buscada` es el nombre de la lista de la ONU y `encontrada` el de GeoNames;
  // el segundo solo se enseña cuando no coinciden, que es cuando importa.
  const alias =
    p.encontrada && p.encontrada !== p.buscada
      ? `<p class="ficha__alias">GeoNames: ${p.encontrada}</p>`
      : "";
  // El estado depende de dónde esté el reloj, que es lo que ata la ficha al
  // slider: la misma ciudad dice una cosa u otra según el momento.
  const dentro = min <= t;
  return `
    <div class="ficha__cabecera">
      <h2 class="ficha__ciudad">${p.buscada}</h2>
      <span class="ficha__pais">${p.pais}</span>
    </div>
    ${alias}
    <p class="ficha__estado ${dentro ? "is-dentro" : ""}">
      ${dentro ? `Ya en ${meta.anio}` : `Aún en ${meta.anio - 1}`}
    </p>
    <p class="ficha__hora">
      <span class="ficha__hora-cifra">${reloj(min)}</span>
      <span class="ficha__hora-dia">${dia(min)}, hora peninsular</span>
    </p>
    <p class="ficha__delta">${respectoAEspana(min)}</p>
    <dl class="ficha__datos">
      <dt>Puesto</dt><dd>${puesto(min)} de ${meta.total}</dd>
      <dt>Huso</dt><dd>${p.huso_horario}</dd>
      <dt>UTC</dt><dd>${p.gmt}</dd>
    </dl>
  `;
}

// El tooltip del hover dice lo mínimo para comparar dos ciudades sin clicar:
// nombre y hora peninsular a la que entra. El resto está en la ficha.
function tooltip(map) {
  const globo = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    offset: 12,
    className: "globo",
  });

  map.on("mousemove", "ciudades-punto", (e) => {
    const f = e.features[0];
    const min = Number(f.properties.t);
    map.getCanvas().style.cursor = "pointer";
    globo
      .setLngLat(f.geometry.coordinates.slice())
      .setHTML(
        `<span class="globo__hora">${reloj(min)}</span>
         <span class="globo__ciudad">${f.properties.buscada}</span>
         <span class="globo__delta">${min === 0 ? "con España" : (min < 0 ? "−" : "+") + duracion(Math.abs(min))}</span>`,
      )
      .addTo(map);
  });

  map.on("mouseleave", "ciudades-punto", () => {
    map.getCanvas().style.cursor = "";
    globo.remove();
  });
}

// --- arranque -------------------------------------------------------------------

async function main() {
  const protocolo = new pmtiles.Protocol();
  maplibregl.addProtocol("pmtiles", protocolo.tile);
  const urlTiles = new URL("datos/ciudades.pmtiles", window.location.href).href;

  meta = await (await fetch("datos/meta.json")).json();
  t = meta.tmin;
  // El año del titular sale de los datos, no del HTML: si mañana se regenera
  // para otro año, la cabecera no se queda en el viejo.
  $("titulo-anio").textContent = meta.anio;

  const map = new maplibregl.Map({
    container: "map",
    style: {
      version: 8,
      sources: {
        basemap: {
          type: "raster",
          tiles: [BASEMAP_URL],
          tileSize: 256,
          attribution: "Tiles &copy; Esri",
        },
        ciudades: { type: "vector", url: `pmtiles://${urlTiles}` },
        // La recalcula `aplicar()` en cada paso del reloj.
        noche: { type: "geojson", data: poligonoNoche(meta.tmin) },
        espana: {
          type: "geojson",
          data: { type: "Feature", geometry: { type: "Point", coordinates: MADRID } },
        },
      },
      layers: [
        { id: "basemap", type: "raster", source: "basemap" },
        {
          // Va justo encima del mapa base y debajo de todo lo demás: oscurece la
          // geografía, no los datos. Sin borde: el crepúsculo no es una línea.
          id: "noche",
          type: "fill",
          source: "noche",
          paint: {
            "fill-color": esOscuro ? "#000000" : "#0b1a2b",
            "fill-opacity": esOscuro ? 0.35 : 0.22,
          },
        },
        {
          // El frente de la ola: el aro que marca quién acaba de entrar. Va
          // debajo de los puntos para que no les tape el relleno.
          id: "ciudades-frente",
          type: "circle",
          source: "ciudades",
          "source-layer": "ciudades",
          filter: ["==", ["get", "t"], -99999],
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 11, 4, 18, 8, 26],
            "circle-color": MENTA,
            "circle-opacity": 0.18,
            "circle-stroke-width": 1,
            "circle-stroke-color": MENTA,
            "circle-stroke-opacity": 0.55,
          },
        },
        {
          id: "ciudades-punto",
          type: "circle",
          source: "ciudades",
          "source-layer": "ciudades",
          paint: {
            // Crece con el zoom para que a nivel mundial sea una marca legible
            // sin empastar Asia oriental, donde los puntos casi se tocan.
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 3.5, 4, 6, 8, 10],
            "circle-color": AUN_NO,
            "circle-stroke-width": 1,
            "circle-stroke-color": BORDE_AUN_NO,
          },
        },
        {
          // España es desde donde se mira, así que su punto es más grande y con
          // el aro más grueso que los de las ciudades. Hueco mientras aquí sigue
          // siendo 31 de diciembre; se rellena de menta a las 00:00.
          id: "espana-punto",
          type: "circle",
          source: "espana",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 6, 4, 10, 8, 14],
            "circle-color": TRANSPARENTE,
            "circle-stroke-width": 2.5,
            "circle-stroke-color": MENTA,
          },
        },
      ],
    },
    // El corte del mapa cae en mitad del Pacífico (−138°), que es el único
    // hueco ancho que queda entre ciudades: 19,5° hasta la más próxima. Con el
    // centro anterior (20°) el corte pasaba a 2,5° de Kiritimati, justo la
    // primera en entrar. Así la ola cruza el mapa entero de derecha a izquierda
    // sin que se parta nada, y España queda a un tercio del borde.
    center: [42, 15],
    zoom: ZOOM_INICIAL,
    minZoom: ZOOM_MINIMO,
    maxZoom: 8,
    attributionControl: true,
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  tooltip(map);

  // La tarjeta del tiempo flota encima del mapa, así que en móvil —y sobre todo
  // embebido, donde el alto útil son 430 px— se le dice a la cámara que ese
  // trozo de abajo no cuenta: el mundo se centra en lo que queda a la vista en
  // vez de quedarse medio tapado. Es padding de cámara, no CSS: la tarjeta
  // sigue donde estaba, lo que se mueve es el mapa.
  function apartarDeLaTarjeta(mapa) {
    if (!esMovil) return;
    const tarjeta = document.querySelector(".tiempo");
    if (!tarjeta) return;
    const alto = tarjeta.offsetHeight + 8; // +8: lo que separa la tarjeta del borde
    mapa.setPadding({ top: 0, right: 0, bottom: alto, left: 0 });
  }

  map.on("click", "ciudades-punto", (e) => {
    const f = e.features[0];
    new maplibregl.Popup(POPUP_OPTIONS)
      // En el punto, no donde se pulsó: con círculos pequeños el cursor cae
      // fuera del centro y el popup quedaría descolgado.
      .setLngLat(f.geometry.coordinates.slice())
      .setHTML(popupHtml(f.properties))
      .addTo(map);
  });

  map.on("load", () => {
    dibujarEje();
    controles(map);
    aplicar(map);
    apartarDeLaTarjeta(map);
    // Arranca solo porque la animación *es* el contenido; quien haya pedido no
    // tener animaciones se queda en el primer fotograma y mueve el slider.
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      parar();
    } else {
      reproducir(map);
    }
  });
}

main();
