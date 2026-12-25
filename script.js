// ==========================================
// METROPOLE 2.4 — SYMULACJA I ZARZĄDZANIE
// ==========================================

// MAPA
const map = L.map("cityMap", { zoomControl: false })
    .setView([50.0121, 20.9858], 13);

L.control.zoom({ position: "topright" }).addTo(map);

L.tileLayer("https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png", {
    maxZoom: 19,
    subdomains: "abc",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, Tiles style by HOT'
}).addTo(map);

// KONFIGURACJA
const ROUTING_URL = "https://router.project-osrm.org";

const STOP_STORAGE_KEY = "metropole_bus_stops";
const LINE_STORAGE_KEY = "metropole_bus_lines";
const BUS_STORAGE_KEY = "metropole_buses";
const CLOCK_STORAGE_KEY = "metropole_clock";

const BUS_SPEED = 7; // m/s w czasie symulacji
const STOP_DWELL_TIME = 2000; // ms bazowego postoju (skalowane przez prędkość)

const PARALLEL_LINE_DISTANCE = 8;
const PARALLEL_LINE_DETECTION_DISTANCE = 13;
const PARALLEL_LINE_SAMPLE_STEP = 12;
const PARALLEL_LINE_DIRECTION_THRESHOLD = 0.85;
const PARALLEL_LINE_SMOOTHING_RADIUS = 2;

const PASSENGER_CAPACITY = 60;
const PASSENGER_GENERATION_INTERVAL = 75; // sekundy symulacji
const PASSENGER_BOARDING_TIME = 250; // ms na pasażera (skalowane przez prędkość)
const PASSENGER_QUEUE_CAPACITY = 25;

const CLOCK_START = 5 * 60; // 05:00
const CLOCK_END = 24 * 60; // 24:00
const NIGHT_DURATION = 10000; // 10 s realnego czasu na przerwę nocną

const lineColors = [
    "#e74c3c", "#3498db", "#2ecc71", "#9b59b6",
    "#f39c12", "#1abc9c", "#e84393", "#7f8c8d"
];

// ELEMENTY INTERFEJSU
const $ = id => document.getElementById(id);

const statusEl = $("status");
const clockEl = $("simulationClock");

const addStopButton = $("addStopButton");
const deleteStopButton = $("deleteStopButton");

const lineNumberInput = $("lineNumber");
const createLineButton = $("createLineButton");
const finishLineButton = $("finishLineButton");
const cancelLineButton = $("cancelLineButton");
const deleteLineButton = $("deleteLineButton");

const busNameInput = $("busNameInput");
const busLineSelect = $("busLineSelect");
const addBusButton = $("addBusButton");
const deleteBusButton = $("deleteBusButton");

const simulationButton = $("simulationButton");
const simulationSpeedSelect = $("simulationSpeed");

const stopCount = $("stopCount");
const lineCount = $("lineCount");
const busCount = $("busCount");

const lineList = $("lineList");
const busList = $("busList");
const toolDescription = $("toolDescription");

// STAN APLIKACJI
let stops = [];
let lines = [];
let buses = [];

let addingStops = false;
let creatingLine = false;
let editingLineRoute = false;

let selectedStopId = null;
let selectedLineId = null;
let selectedBusId = null;

let draftLine = null;
let editingLineId = null;

let simulationRunning = false;
let simulationMinutes = CLOCK_START;
let nightMode = false;
let nightElapsed = 0;

let animationFrame = null;
let lastFrameTime = null;
let saveTimer = 0;
let tooltipsDirty = true;

let currentPanel = null;

const stopMarkers = L.layerGroup().addTo(map);
const routeLayers = L.layerGroup().addTo(map);
const busMarkers = L.layerGroup().addTo(map);

const routeCache = new Map();
const stopMarkerById = new Map();
const busMarkerById = new Map();

// ==========================================
// WCZYTYWANIE I ZAPIS DANYCH
// ==========================================

function loadData() {
    try {
        stops = JSON.parse(localStorage.getItem(STOP_STORAGE_KEY) || "[]");
    } catch {
        stops = [];
    }

    if (!Array.isArray(stops)) stops = [];

    stops = stops.filter(stop =>
        stop &&
        Number.isFinite(stop.id) &&
        Number.isFinite(stop.lat) &&
        Number.isFinite(stop.lng)
    );

    try {
        lines = JSON.parse(localStorage.getItem(LINE_STORAGE_KEY) || "[]");
    } catch {
        lines = [];
    }

    if (!Array.isArray(lines)) lines = [];

    lines = lines.filter(line =>
        line &&
        Number.isFinite(line.id) &&
        typeof line.number === "string" &&
        Array.isArray(line.stopIds)
    ).map((line, index) => ({
        ...line,
        stopIds: line.stopIds.filter(id =>
            stops.some(stop => stop.id === id)
        ),
        color: line.color || lineColors[index % lineColors.length],
        routeCoordinates: Array.isArray(line.routeCoordinates)
            ? line.routeCoordinates.filter(point =>
                Array.isArray(point) &&
                Number.isFinite(point[0]) &&
                Number.isFinite(point[1])
            )
            : null
    })).filter(line => line.stopIds.length >= 2);

    try {
        buses = JSON.parse(localStorage.getItem(BUS_STORAGE_KEY) || "[]");
    } catch {
        buses = [];
    }

    if (!Array.isArray(buses)) buses = [];

    buses = buses.filter(bus =>
        bus &&
        Number.isFinite(bus.id) &&
        typeof bus.name === "string" &&
        Number.isFinite(bus.lineId) &&
        Number.isFinite(bus.distance) &&
        (bus.direction === 1 || bus.direction === -1) &&
        lines.some(line => line.id === bus.lineId)
    ).map(bus => ({
        ...bus,
        dwellRemaining: Number.isFinite(bus.dwellRemaining) && bus.dwellRemaining > 0
            ? bus.dwellRemaining
            : 0,
        nextStopIndex: undefined,
        passengerGroups: Array.isArray(bus.passengerGroups)
            ? bus.passengerGroups
            : [],
        passengersTransported: Number.isFinite(bus.passengersTransported)
            ? bus.passengersTransported
            : 0
    }));

    try {
        const savedClock = JSON.parse(localStorage.getItem(CLOCK_STORAGE_KEY) || "null");

        if (savedClock && typeof savedClock === "object") {
            const minutes = Number(savedClock.simulationMinutes);
            const savedNight = Boolean(savedClock.nightMode);
            const savedNightElapsed = Number(savedClock.nightElapsed);

            if (Number.isFinite(minutes) && minutes >= CLOCK_START && minutes <= CLOCK_END + 300) {
                simulationMinutes = minutes;
                nightMode = savedNight && minutes >= CLOCK_END;
                nightElapsed = nightMode && Number.isFinite(savedNightElapsed)
                    ? Math.max(0, Math.min(savedNightElapsed, NIGHT_DURATION))
                    : 0;
            }
        }
    } catch {
        simulationMinutes = CLOCK_START;
        nightMode = false;
        nightElapsed = 0;
    }
}

function saveStops() {
    localStorage.setItem(STOP_STORAGE_KEY, JSON.stringify(stops));
}

function saveLines() {
    localStorage.setItem(LINE_STORAGE_KEY, JSON.stringify(lines));
}

function saveBuses() {
    localStorage.setItem(BUS_STORAGE_KEY, JSON.stringify(
        buses.map(bus => ({
            id: bus.id,
            name: bus.name,
            lineId: bus.lineId,
            distance: bus.distance,
            direction: bus.direction,
            dwellRemaining: bus.dwellRemaining || 0,
            passengerGroups: bus.passengerGroups || [],
            passengersTransported: bus.passengersTransported || 0
        }))
    ));
}

function saveClock() {
    localStorage.setItem(CLOCK_STORAGE_KEY, JSON.stringify({
        simulationMinutes,
        nightMode,
        nightElapsed
    }));
}

function saveAllState() {
    saveStops();
    saveLines();
    saveBuses();
    saveClock();
}

// ==========================================
// FUNKCJE POMOCNICZE
// ==========================================

function formatDistance(meters) {
    if (!Number.isFinite(meters)) return "—";

    return meters < 1000
        ? Math.round(meters) + " m"
        : (meters / 1000).toFixed(1) + " km";
}

function formatSimulationClock(minutes) {
    const normalized = ((Math.floor(minutes) % 1440) + 1440) % 1440;
    const hours = Math.floor(normalized / 60);
    const mins = normalized % 60;

    return String(hours).padStart(2, "0") + ":" +
        String(mins).padStart(2, "0");
}

function updateSimulationClock() {
    if (!clockEl) return;
    clockEl.textContent = formatSimulationClock(simulationMinutes);
}

function generateStopName() {
    let n = 1;
    while (stops.some(stop => stop.name === "Przystanek " + n)) n++;
    return "Przystanek " + n;
}

function getLine(id) {
    return lines.find(line => line.id === id);
}

function getBus(id) {
    return buses.find(bus => bus.id === id);
}

function getStop(id) {
    return stops.find(stop => stop.id === id);
}

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}

// ==========================================
// IKONY MAPY
// ==========================================

function createStopIcon(selected = false) {
    return L.divIcon({
        className: "stop-icon-wrapper",
        html: `<div class="bus-stop-icon ${selected ? "selected" : ""}"></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11]
    });
}

function createBusIcon(bus, line, selected = false) {
    return L.divIcon({
        className: "bus-icon-wrapper",
        html: `<div class="bus-marker ${selected ? "selected" : ""}" style="background:${line.color}">${escapeHTML(bus.name)}</div>`,
        iconSize: [44, 24],
        iconAnchor: [22, 12]
    });
}

// ==========================================
// GEOMETRIA TRASY
// ==========================================

function getRouteInfo(line) {
    if (routeCache.has(line.id)) return routeCache.get(line.id);

    if (!line.routeCoordinates || line.routeCoordinates.length < 2) {
        return null;
    }

    const coordinates = line.routeCoordinates;
    const cumulative = [0];

    for (let i = 1; i < coordinates.length; i++) {
        const a = L.latLng(coordinates[i - 1]);
        const b = L.latLng(coordinates[i]);

        cumulative.push(cumulative[i - 1] + a.distanceTo(b));
    }

    const totalDistance = cumulative[cumulative.length - 1];

    if (!Number.isFinite(totalDistance) || totalDistance <= 0) return null;

    const events = [];
    let previousAlong = 0;

    for (const stopId of line.stopIds) {
        const stop = getStop(stopId);
        if (!stop) continue;

        const p = L.latLng(stop.lat, stop.lng);

        const metersPerLat = 111320;
        const metersPerLng = 111320 * Math.cos(p.lat * Math.PI / 180);

        let bestGap = Infinity;
        let bestAlong = previousAlong;

        for (let i = 0; i < coordinates.length - 1; i++) {
            const segmentStart = cumulative[i];
            const segmentEnd = cumulative[i + 1];

            if (segmentEnd < previousAlong - 1) continue;

            const a = coordinates[i];
            const b = coordinates[i + 1];

            const ax = (a[1] - p.lng) * metersPerLng;
            const ay = (a[0] - p.lat) * metersPerLat;
            const bx = (b[1] - p.lng) * metersPerLng;
            const by = (b[0] - p.lat) * metersPerLat;

            const dx = bx - ax;
            const dy = by - ay;
            const lengthSquared = dx * dx + dy * dy;

            let t = lengthSquared > 0
                ? (-(ax * dx) - (ay * dy)) / lengthSquared
                : 0;

            t = Math.max(0, Math.min(1, t));

            let along = segmentStart + (segmentEnd - segmentStart) * t;
            along = Math.max(along, previousAlong);

            const qx = ax + t * dx;
            const qy = ay + t * dy;
            const gap = Math.hypot(qx, qy);

            if (gap < bestGap) {
                bestGap = gap;
                bestAlong = along;
            }
        }

        events.push({
            stopId: stop.id,
            name: stop.name,
            distance: Math.max(previousAlong, Math.min(bestAlong, totalDistance))
        });

        previousAlong = events[events.length - 1].distance;

        if (bestGap > 250) {
            console.warn(`Przystanek ${stop.name} jest daleko od trasy.`);
        }
    }

    const info = { coordinates, cumulative, totalDistance, events };
    routeCache.set(line.id, info);

    return info;
}

function getPointAtDistance(info, distance) {
    const target = Math.max(0, Math.min(distance, info.totalDistance));

    let i = 0;

    while (i < info.cumulative.length - 2 && info.cumulative[i + 1] < target) {
        i++;
    }

    const startD = info.cumulative[i];
    const endD = info.cumulative[i + 1];
    const segmentLength = endD - startD;

    const t = segmentLength > 0 ? (target - startD) / segmentLength : 0;

    const a = info.coordinates[i];
    const b = info.coordinates[i + 1];

    return [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t
    ];
}

// ==========================================
// RÓWNOLEGŁE ODCINKI LINII
// ==========================================

function toLocalCoordinates(point, reference) {
    const metersPerLat = 111320;
    const metersPerLng =
        111320 * Math.cos(reference[0] * Math.PI / 180);

    return {
        x: (point[1] - reference[1]) * metersPerLng,
        y: (point[0] - reference[0]) * metersPerLat
    };
}

function fromLocalCoordinates(point, reference) {
    const metersPerLat = 111320;
    const metersPerLng =
        111320 * Math.cos(reference[0] * Math.PI / 180);

    return [
        reference[0] + point.y / metersPerLat,
        reference[1] + point.x / metersPerLng
    ];
}

function sampleRoute(coordinates, step = PARALLEL_LINE_SAMPLE_STEP) {
    if (!coordinates || coordinates.length < 2) return [];

    const cumulative = [0];

    for (let i = 1; i < coordinates.length; i++) {
        cumulative.push(
            cumulative[i - 1] +
            L.latLng(coordinates[i - 1]).distanceTo(
                L.latLng(coordinates[i])
            )
        );
    }

    const totalDistance = cumulative[cumulative.length - 1];

    if (totalDistance <= 0) return [];

    const samples = [];

    for (let distance = 0; distance < totalDistance; distance += step) {
        let segmentIndex = 0;

        while (
            segmentIndex < cumulative.length - 2 &&
            cumulative[segmentIndex + 1] < distance
        ) {
            segmentIndex++;
        }

        const segmentStart = cumulative[segmentIndex];
        const segmentEnd = cumulative[segmentIndex + 1];
        const segmentLength = segmentEnd - segmentStart;

        const t = segmentLength > 0
            ? (distance - segmentStart) / segmentLength
            : 0;

        const a = coordinates[segmentIndex];
        const b = coordinates[segmentIndex + 1];

        samples.push([
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t
        ]);
    }

    samples.push(coordinates[coordinates.length - 1]);

    return samples;
}

function normalizeDirection(dx, dy) {
    const length = Math.hypot(dx, dy);

    if (length === 0) return null;

    dx /= length;
    dy /= length;

    if (dx < 0 || (Math.abs(dx) < 0.000001 && dy < 0)) {
        dx *= -1;
        dy *= -1;
    }

    return { x: dx, y: dy };
}

function getSampleDirection(samples, index, reference) {
    const previous = samples[Math.max(0, index - 1)];
    const next = samples[Math.min(samples.length - 1, index + 1)];

    const a = toLocalCoordinates(previous, reference);
    const b = toLocalCoordinates(next, reference);

    return normalizeDirection(b.x - a.x, b.y - a.y);
}

function getClosestSegmentInfo(point, coordinates, reference) {
    const p = toLocalCoordinates(point, reference);

    let bestDistance = Infinity;
    let bestDirection = null;

    for (let i = 0; i < coordinates.length - 1; i++) {
        const a = toLocalCoordinates(coordinates[i], reference);
        const b = toLocalCoordinates(coordinates[i + 1], reference);

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const lengthSquared = dx * dx + dy * dy;

        if (lengthSquared === 0) continue;

        let t = (
            (p.x - a.x) * dx +
            (p.y - a.y) * dy
        ) / lengthSquared;

        t = Math.max(0, Math.min(1, t));

        const closestX = a.x + t * dx;
        const closestY = a.y + t * dy;

        const distance = Math.hypot(
            p.x - closestX,
            p.y - closestY
        );

        if (distance < bestDistance) {
            bestDistance = distance;
            bestDirection = normalizeDirection(dx, dy);
        }
    }

    return {
        distance: bestDistance,
        direction: bestDirection
    };
}

function areLocallyParallel(point, ownDirection, otherLine, reference) {
    if (!otherLine.routeCoordinates || !ownDirection) return false;

    const closest = getClosestSegmentInfo(
        point,
        otherLine.routeCoordinates,
        reference
    );

    if (
        closest.distance > PARALLEL_LINE_DETECTION_DISTANCE ||
        !closest.direction
    ) {
        return false;
    }

    const dot =
        ownDirection.x * closest.direction.x +
        ownDirection.y * closest.direction.y;

    return Math.abs(dot) >= PARALLEL_LINE_DIRECTION_THRESHOLD;
}

function smoothOffsets(offsets) {
    const radius = PARALLEL_LINE_SMOOTHING_RADIUS;

    return offsets.map((value, index) => {
        let total = 0;
        let count = 0;

        for (
            let i = Math.max(0, index - radius);
            i <= Math.min(offsets.length - 1, index + radius);
            i++
        ) {
            total += offsets[i];
            count++;
        }

        return count > 0 ? total / count : value;
    });
}

function createSeparatedRoute(line, allLines) {
    const coordinates = line.routeCoordinates;

    if (!coordinates || coordinates.length < 2) {
        return coordinates;
    }

    const samples = sampleRoute(coordinates);

    if (samples.length < 2) return coordinates;

    const reference = samples[0];

    const lineOrder = allLines
        .filter(item =>
            item.routeCoordinates &&
            item.routeCoordinates.length >= 2
        )
        .map(item => item.id);

    const rawOffsets = [];

    for (let i = 0; i < samples.length; i++) {
        const point = samples[i];
        const ownDirection = getSampleDirection(samples, i, reference);

        if (!ownDirection) {
            rawOffsets.push(0);
            continue;
        }

        const matchingLines = [line];

        for (const otherLine of allLines) {
            if (otherLine.id === line.id) continue;

            if (areLocallyParallel(point, ownDirection, otherLine, reference)) {
                matchingLines.push(otherLine);
            }
        }

        if (matchingLines.length < 2) {
            rawOffsets.push(0);
            continue;
        }

        matchingLines.sort((a, b) =>
            lineOrder.indexOf(a.id) - lineOrder.indexOf(b.id)
        );

        const position = matchingLines.findIndex(item => item.id === line.id);
        const center = (matchingLines.length - 1) / 2;

        rawOffsets.push((position - center) * PARALLEL_LINE_DISTANCE);
    }

    const finalOffsets = smoothOffsets(rawOffsets);

    return samples.map((point, index) => {
        const offset = finalOffsets[index];

        if (Math.abs(offset) < 0.1) return point;

        const direction = getSampleDirection(samples, index, reference);

        if (!direction) return point;

        const normalX = -direction.y;
        const normalY = direction.x;

        const local = toLocalCoordinates(point, reference);

        return fromLocalCoordinates({
            x: local.x + normalX * offset,
            y: local.y + normalY * offset
        }, reference);
    });
}

function getDisplayedRoute(line) {
    const allLines = lines.filter(item =>
        item.routeCoordinates &&
        item.routeCoordinates.length >= 2
    );

    return createSeparatedRoute(line, allLines);
}

// ==========================================
// INDEKS NASTĘPNEGO PRZYSTANKU
// ==========================================

function initializeBusStopIndex(bus, info) {
    const epsilon = 0.5;

    if (bus.direction === 1) {
        bus.nextStopIndex = info.events.findIndex(event =>
            event.distance > bus.distance + epsilon
        );

        if (bus.nextStopIndex === -1) {
            bus.nextStopIndex = info.events.length;
        }
    } else {
        bus.nextStopIndex = -1;

        for (let i = info.events.length - 1; i >= 0; i--) {
            if (info.events[i].distance < bus.distance - epsilon) {
                bus.nextStopIndex = i;
                break;
            }
        }
    }
}

// ==========================================
// AKTUALIZACJA INTERFEJSU
// ==========================================

function updateInterface() {
    stopCount.textContent = stops.length;
    lineCount.textContent = lines.length;
    busCount.textContent = buses.length;

    $("overviewStopCount").textContent = stops.length;
    $("overviewLineCount").textContent = lines.length;
    $("overviewBusCount").textContent = buses.length;

    deleteStopButton.disabled = selectedStopId === null || creatingLine || editingLineRoute;
    deleteLineButton.disabled = selectedLineId === null || creatingLine || editingLineRoute;
    deleteBusButton.disabled = selectedBusId === null;

    finishLineButton.disabled =
        !creatingLine || !draftLine || draftLine.stopIds.length < 2;

    cancelLineButton.disabled = !creatingLine;
    createLineButton.disabled = creatingLine || editingLineRoute;
    addStopButton.disabled = creatingLine || editingLineRoute;

    addBusButton.disabled = !busLineSelect.value || creatingLine || editingLineRoute;

    simulationButton.textContent = simulationRunning
        ? "Zatrzymaj symulację"
        : "Uruchom symulację";

    const simToolbarBtn = $("simulationToolbarButton");
    const simIconPlay = $("simIconPlay");
    const simIconPause = $("simIconPause");

    if (simToolbarBtn) {
        simToolbarBtn.classList.toggle("is-running", simulationRunning);
        simToolbarBtn.title = simulationRunning
            ? "Zatrzymaj symulację"
            : "Uruchom symulację";
    }

    if (simIconPlay && simIconPause) {
        simIconPlay.hidden = simulationRunning;
        simIconPause.hidden = !simulationRunning;
    }

    if (nightMode && simulationRunning) {
        statusEl.textContent = "Przerwa nocna";
    } else if (simulationRunning) {
        statusEl.textContent = "Symulacja aktywna";
    } else {
        statusEl.textContent = "Symulacja zatrzymana";
    }

    updateSimulationClock();
}

// ==========================================
// PRZYSTANKI
// ==========================================

function formatStopTooltip(stop) {
    return `${escapeHTML(stop.name)}<br>` +
        `Oczekujący pasażerowie: ${getWaitingPassengerCount(stop)}`;
}

function formatBusTooltip(bus, line) {
    return `${escapeHTML(bus.name)} · Linia ${escapeHTML(line.number)}<br>` +
        `Pasażerowie: ${getBusPassengerCount(bus)}/${PASSENGER_CAPACITY}`;
}

function renderStops() {
    cleanInactiveStopQueues();
    stopMarkers.clearLayers();
    stopMarkerById.clear();

    stops.forEach(stop => {
        const marker = L.marker([stop.lat, stop.lng], {
            icon: createStopIcon(stop.id === selectedStopId),
            bubblingMouseEvents: false
        });

        marker.bindTooltip(formatStopTooltip(stop));

        marker.on("click", () => {
            if (creatingLine || editingLineRoute) {
                addStopToDraft(stop.id);
            } else if (!addingStops) {
                selectStop(stop.id);
            }
        });

        stopMarkers.addLayer(marker);
        stopMarkerById.set(stop.id, marker);
    });
}

function addStop(position) {
    const stop = {
        id: Date.now() + Math.random(),
        name: generateStopName(),
        lat: position.lat,
        lng: position.lng,
        waitingPassengers: [],
        passengersGenerated: 0
    };

    stops.push(stop);
    selectedStopId = stop.id;

    saveStops();
    renderAll();

    toolDescription.textContent = "Dodano: " + stop.name;
}

function selectStop(id) {
    const stop = getStop(id);
    if (!stop) return;

    selectedStopId = id;
    selectedLineId = null;
    selectedBusId = null;

    renderAll();
    toolDescription.textContent = "Zaznaczono: " + stop.name;
}

function toggleAddMode() {
    if (creatingLine || editingLineRoute) return;

    addingStops = !addingStops;

    addStopButton.textContent = addingStops
        ? "Zakończ dodawanie"
        : "+ Dodaj przystanek";

    toolDescription.textContent = addingStops
        ? "Kliknij mapę, aby dodać przystanek."
        : "Tryb dodawania zakończony.";
}

async function deleteSelectedStop() {
    if (selectedStopId === null || creatingLine || editingLineRoute) return;

    const removedId = selectedStopId;
    const oldStop = getStop(removedId);

    stops = stops.filter(stop => stop.id !== removedId);

    lines = lines.map(line => ({
        ...line,
        stopIds: line.stopIds.filter(id => id !== removedId),
        routeCoordinates: null,
        distance: null,
        duration: null
    })).filter(line => line.stopIds.length >= 2);

    buses = buses.filter(bus =>
        lines.some(line => line.id === bus.lineId)
    );

    buses.forEach(bus => {
        bus.distance = 0;
        bus.direction = 1;
        bus.dwellRemaining = 0;
        bus.nextStopIndex = undefined;
        bus.passengerGroups = [];
    });

    routeCache.clear();

    selectedStopId = null;
    selectedLineId = null;
    selectedBusId = null;

    cleanInactiveStopQueues();
    saveAllState();

    renderAll();

    toolDescription.textContent = "Aktualizuję trasy...";
    await recalculateMissingRoutes();

    routeCache.clear();
    renderAll();

    toolDescription.textContent = "Usunięto: " + (oldStop?.name || "przystanek");
}

// ==========================================
// LINIE — LISTA I RYSOWANIE
// ==========================================

function renderLineList() {
    lineList.innerHTML = "";

    lines.forEach(line => {
        const button = document.createElement("button");
        button.className = "line-item";

        if (line.id === selectedLineId) button.classList.add("active");

        const color = document.createElement("span");
        color.className = "line-color";
        color.style.backgroundColor = line.color;

        const name = document.createElement("span");
        name.className = "line-name";
        name.textContent = "Linia " + line.number +
            " · " + formatDistance(line.distance);

        button.append(color, name);
        button.addEventListener("click", () => {
            if (!creatingLine && !editingLineRoute) openLineDetails(line.id);
        });

        lineList.appendChild(button);
    });
}

function renderLines() {
    routeLayers.clearLayers();

    const orderedLines = [
        ...lines.filter(line => line.id !== selectedLineId),
        ...lines.filter(line => line.id === selectedLineId)
    ];

    orderedLines.forEach(line => {
        if (!line.routeCoordinates || line.routeCoordinates.length < 2) return;

        const displayCoordinates = getDisplayedRoute(line);

        const route = L.polyline(displayCoordinates, {
            color: line.color,
            weight: line.id === selectedLineId ? 8 : 5,
            opacity: line.id === selectedLineId ? 1 : 0.9,
            bubblingMouseEvents: false,
            lineCap: "round",
            lineJoin: "round"
        });

        route.bindTooltip("Linia " + escapeHTML(line.number));

        route.on("click", () => {
            if (!creatingLine && !editingLineRoute) openLineDetails(line.id);
        });

        routeLayers.addLayer(route);
    });

    renderLineList();
}

// ==========================================
// TWORZENIE I WYZNACZANIE TRAS
// ==========================================

async function calculateLineRoute(lineId) {
    const line = getLine(lineId);

    if (!line || line.stopIds.length < 2) return false;

    const originalStopIds = [...line.stopIds];
    const lineStops = originalStopIds.map(id => getStop(id));

    if (lineStops.some(stop => !stop)) return false;

    const coordinates = lineStops
        .map(stop => `${stop.lng},${stop.lat}`)
        .join(";");

    const url = `${ROUTING_URL}/route/v1/driving/${coordinates}` +
        "?overview=full&geometries=geojson&steps=false";

    try {
        const response = await fetch(url);

        if (!response.ok) {
            throw new Error("Błąd serwera tras: " + response.status);
        }

        const data = await response.json();

        if (data.code !== "Ok" || !data.routes?.[0]?.geometry) {
            throw new Error(data.code || "Nie znaleziono trasy");
        }

        const current = getLine(lineId);

        if (
            !current ||
            JSON.stringify(current.stopIds) !== JSON.stringify(originalStopIds)
        ) {
            return false;
        }

        const route = data.routes[0];

        current.routeCoordinates = route.geometry.coordinates.map(point => [
            point[1], point[0]
        ]);

        current.distance = route.distance;
        current.duration = route.duration;

        routeCache.delete(lineId);
        saveLines();

        return true;
    } catch (error) {
        console.error("Błąd wyznaczania trasy:", error);
        return false;
    }
}

async function recalculateMissingRoutes() {
    for (const line of [...lines]) {
        if (!line.routeCoordinates || line.routeCoordinates.length < 2) {
            await calculateLineRoute(line.id);
        }
    }
}

function resetRouteEditState() {
    editingLineRoute = false;
    editingLineId = null;
    draftLine = null;

    $("lineRouteEditControls").hidden = true;
    $("editLineRouteButton").disabled = false;
    $("saveLineRouteButton").disabled = false;
    $("cancelLineRouteButton").disabled = false;
}

function startLineCreation() {
    const number = lineNumberInput.value.trim();

    if (!number) {
        toolDescription.textContent = "Wpisz numer linii.";
        return;
    }

    if (lines.some(line => line.number === number)) {
        toolDescription.textContent = "Taka linia już istnieje.";
        return;
    }

    if (stops.length < 2) {
        toolDescription.textContent = "Potrzebujesz przynajmniej dwóch przystanków.";
        return;
    }

    resetRouteEditState();

    addingStops = false;
    addStopButton.textContent = "+ Dodaj przystanek";

    creatingLine = true;
    draftLine = { number, stopIds: [] };

    selectedStopId = null;
    selectedLineId = null;
    selectedBusId = null;

    toolDescription.textContent =
        "Klikaj przystanki w kolejności przebiegu linii.";

    renderAll();
}

function addStopToDraft(stopId) {
    if (!draftLine) return;

    if (draftLine.stopIds.includes(stopId)) {
        if (editingLineRoute) {
            $("lineRouteEditStatus").textContent = "Ten przystanek jest już na trasie.";
        } else {
            toolDescription.textContent = "Ten przystanek jest już na trasie.";
        }
        return;
    }

    draftLine.stopIds.push(stopId);

    const stop = getStop(stopId);

    if (editingLineRoute) {
        $("lineRouteEditStatus").textContent =
            "Dodano " + stop.name + ". Przystanków: " + draftLine.stopIds.length;
    } else {
        toolDescription.textContent =
            "Dodano " + stop.name + ". Przystanków na trasie: " +
            draftLine.stopIds.length;
    }

    updateInterface();
}

async function finishLineCreation() {
    if (!creatingLine || !draftLine || draftLine.stopIds.length < 2) return;

    const newLine = {
        id: Date.now() + Math.random(),
        number: draftLine.number,
        color: lineColors[lines.length % lineColors.length],
        stopIds: [...draftLine.stopIds],
        routeCoordinates: null,
        distance: null,
        duration: null
    };

    lines.push(newLine);

    creatingLine = false;
    draftLine = null;
    selectedLineId = newLine.id;

    lineNumberInput.value = "";

    renderAll();
    toolDescription.textContent = "Wyznaczam trasę linii " + newLine.number + "...";

    saveLines();

    const success = await calculateLineRoute(newLine.id);

    if (!success) {
        lines = lines.filter(line => line.id !== newLine.id);
        selectedLineId = null;

        saveLines();
        renderAll();

        toolDescription.textContent = "Nie udało się wyznaczyć trasy.";
        return;
    }

    renderAll();
    openLineDetails(newLine.id);

    toolDescription.textContent =
        "Utworzono linię " + newLine.number +
        ". Długość: " + formatDistance(newLine.distance);
}

function cancelLineCreation() {
    creatingLine = false;
    draftLine = null;

    toolDescription.textContent = "Tworzenie linii anulowane.";
    renderAll();
}

// ==========================================
// SZCZEGÓŁY I EDYCJA LINII
// ==========================================

function openLineDetails(id) {
    const line = getLine(id);
    if (!line) return;

    if (editingLineRoute && editingLineId !== id) {
        resetRouteEditState();
    }

    selectedLineId = id;
    selectedStopId = null;
    selectedBusId = null;

    $("lineListView").hidden = true;
    $("lineDetailView").hidden = false;

    $("lineDetailTitle").textContent = "Linia " + line.number;
    $("lineDetailNumber").value = line.number;
    $("lineDetailColor").value = line.color;
    $("lineDetailSwatch").style.backgroundColor = line.color;

    $("lineDetailDistance").textContent = formatDistance(line.distance);
    $("lineDetailStops").textContent = line.stopIds.length;

    renderLineDetailStops();
    renderAll();

    openPanel("linesPanel");
}

function renderLineDetailStops() {
    const line = getLine(selectedLineId);
    const list = $("lineDetailStopList");

    list.innerHTML = "";

    if (!line) return;

    line.stopIds.forEach(id => {
        const stop = getStop(id);
        if (!stop) return;

        const item = document.createElement("li");
        item.textContent = stop.name;
        list.appendChild(item);
    });
}

function saveLineDetails() {
    const line = getLine(selectedLineId);
    if (!line) return;

    const newNumber = $("lineDetailNumber").value.trim();
    const newColor = $("lineDetailColor").value;

    if (!newNumber) {
        toolDescription.textContent = "Numer linii nie może być pusty.";
        return;
    }

    if (lines.some(item => item.id !== line.id && item.number === newNumber)) {
        toolDescription.textContent = "Taki numer linii już istnieje.";
        return;
    }

    line.number = newNumber;
    line.color = newColor;

    saveLines();
    tooltipsDirty = true;
    renderAll();
    openLineDetails(line.id);

    toolDescription.textContent = "Zapisano zmiany linii " + line.number + ".";
}

function startLineRouteEdit() {
    const line = getLine(selectedLineId);
    if (!line || creatingLine || editingLineRoute) return;

    addingStops = false;
    addStopButton.textContent = "+ Dodaj przystanek";

    editingLineRoute = true;
    editingLineId = line.id;
    draftLine = {
        number: line.number,
        stopIds: []
    };

    $("lineRouteEditControls").hidden = false;
    $("editLineRouteButton").disabled = true;
    $("lineRouteEditStatus").textContent =
        "Klikaj przystanki w nowej kolejności. Dodano: 0.";

    updateInterface();
    toolDescription.textContent = "Edytujesz przebieg linii " + line.number + ".";
}

async function saveLineRouteEdit() {
    const line = getLine(editingLineId);

    if (!line || !draftLine || draftLine.stopIds.length < 2) {
        $("lineRouteEditStatus").textContent =
            "Trasa musi zawierać co najmniej dwa przystanki.";
        return;
    }

    const oldStopIds = [...line.stopIds];
    const newStopIds = [...draftLine.stopIds];

    $("saveLineRouteButton").disabled = true;
    $("cancelLineRouteButton").disabled = true;
    $("lineRouteEditStatus").textContent = "Wyznaczam nową trasę...";

    line.stopIds = newStopIds;
    line.routeCoordinates = null;
    line.distance = null;
    line.duration = null;

    routeCache.delete(line.id);

    const success = await calculateLineRoute(line.id);

    if (!success) {
        line.stopIds = oldStopIds;
        line.routeCoordinates = null;
        line.distance = null;
        line.duration = null;

        routeCache.delete(line.id);
        await calculateLineRoute(line.id);
        saveLines();

        resetRouteEditState();
        renderAll();
        openLineDetails(line.id);

        toolDescription.textContent =
            "Nie udało się zapisać nowego przebiegu. Przywrócono poprzednią kolejność.";
        return;
    }

    resetRouteEditState();

    buses.filter(bus => bus.lineId === line.id).forEach(bus => {
        bus.distance = 0;
        bus.direction = 1;
        bus.dwellRemaining = 0;
        bus.nextStopIndex = undefined;
        bus.passengerGroups = [];
    });

    cleanInactiveStopQueues();
    saveAllState();
    renderAll();
    openLineDetails(line.id);

    toolDescription.textContent = "Zapisano nowy przebieg linii " + line.number + ".";
}

function cancelLineRouteEdit() {
    resetRouteEditState();
    updateInterface();

    toolDescription.textContent = "Anulowano edycję przebiegu.";
}

function deleteSelectedLine() {
    deleteLineById(selectedLineId);
}

function deleteLineById(id) {
    if (id === null || id === undefined) return;

    const line = getLine(id);
    if (!line) return;

    if (editingLineRoute && editingLineId === id) {
        resetRouteEditState();
    }

    buses = buses.filter(bus => bus.lineId !== id);
    lines = lines.filter(item => item.id !== id);

    routeCache.delete(id);

    selectedLineId = null;
    selectedBusId = null;

    cleanInactiveStopQueues();
    saveAllState();

    $("lineListView").hidden = false;
    $("lineDetailView").hidden = true;

    renderAll();

    toolDescription.textContent =
        "Usunięto linię " + line.number + " oraz przypisane do niej autobusy.";
}

// ==========================================
// AUTOBUSY — LISTA I DODAWANIE
// ==========================================

function renderBusLineOptions() {
    const previous = busLineSelect.value;

    busLineSelect.innerHTML = "";

    const available = lines.filter(line =>
        line.routeCoordinates && line.routeCoordinates.length >= 2
    );

    if (available.length === 0) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "Brak gotowych linii";
        busLineSelect.appendChild(option);
        return;
    }

    available.forEach(line => {
        const option = document.createElement("option");
        option.value = String(line.id);
        option.textContent = "Linia " + line.number;
        busLineSelect.appendChild(option);
    });

    if (available.some(line => String(line.id) === previous)) {
        busLineSelect.value = previous;
    }
}

function renderBuses() {
    busMarkers.clearLayers();
    busMarkerById.clear();
    busList.innerHTML = "";

    buses.forEach(bus => {
        const line = getLine(bus.lineId);
        if (!line) return;

        const info = getRouteInfo(line);
        if (!info) return;

        bus.distance = Math.max(0, Math.min(bus.distance, info.totalDistance));

        if (!Number.isInteger(bus.nextStopIndex)) {
            initializeBusStopIndex(bus, info);
        }

        const marker = L.marker(
            getPointAtDistance(info, bus.distance),
            {
                icon: createBusIcon(bus, line, bus.id === selectedBusId),
                bubblingMouseEvents: false,
                zIndexOffset: 1000
            }
        );

        marker.bindTooltip(formatBusTooltip(bus, line));
        marker.on("click", () => openBusDetails(bus.id));

        busMarkers.addLayer(marker);
        busMarkerById.set(bus.id, marker);

        const button = document.createElement("button");
        button.className = "bus-item";

        if (bus.id === selectedBusId) button.classList.add("active");

        const indicator = document.createElement("span");
        indicator.className = "bus-indicator";
        indicator.style.backgroundColor = line.color;

        const name = document.createElement("span");
        name.className = "bus-name";
        name.textContent = bus.name + " · Linia " + line.number;

        button.append(indicator, name);
        button.addEventListener("click", () => openBusDetails(bus.id));

        busList.appendChild(button);
    });
}

function addBus() {
    const lineId = Number(busLineSelect.value);
    const line = getLine(lineId);

    if (!line || !getRouteInfo(line)) {
        toolDescription.textContent = "Wybierz prawidłową linię.";
        return;
    }

    const name = busNameInput.value.trim() || String(buses.length + 1);

    if (buses.some(bus => bus.name === name)) {
        toolDescription.textContent = "Autobus o takim numerze już istnieje.";
        return;
    }

    const bus = {
        id: Date.now() + Math.random(),
        name,
        lineId: line.id,
        distance: 0,
        direction: 1,
        dwellRemaining: 0,
        nextStopIndex: undefined,
        passengerGroups: [],
        passengersTransported: 0
    };

    initializeBusStopIndex(bus, getRouteInfo(line));

    buses.push(bus);
    selectedBusId = bus.id;
    selectedLineId = null;
    selectedStopId = null;

    busNameInput.value = "";

    saveBuses();
    renderAll();
    openBusDetails(bus.id);

    toolDescription.textContent =
        "Dodano autobus " + name + " na linię " + line.number + ".";
}

// ==========================================
// SZCZEGÓŁY I EDYCJA AUTOBUSU
// ==========================================

function renderBusDetailLineOptions(selectedId) {
    const select = $("busDetailLineSelect");
    select.innerHTML = "";

    const available = lines.filter(line =>
        line.routeCoordinates && line.routeCoordinates.length >= 2
    );

    available.forEach(line => {
        const option = document.createElement("option");
        option.value = String(line.id);
        option.textContent = "Linia " + line.number;
        select.appendChild(option);
    });

    select.value = String(selectedId);
}

function openBusDetails(id) {
    const bus = getBus(id);
    if (!bus) return;

    const line = getLine(bus.lineId);

    selectedBusId = id;
    selectedLineId = null;
    selectedStopId = null;

    $("busListView").hidden = true;
    $("busDetailView").hidden = false;

    $("busDetailTitle").textContent = "Autobus " + bus.name;
    $("busDetailName").value = bus.name;
    $("busDetailLine").textContent = line ? "Linia " + line.number : "—";
    $("busDetailDirection").textContent = bus.direction === 1
        ? "W stronę końca trasy"
        : "W stronę początku trasy";

    renderBusDetailLineOptions(bus.lineId);
    renderAll();

    openPanel("busesPanel");
}

function saveBusDetails() {
    const bus = getBus(selectedBusId);
    if (!bus) return;

    const newName = $("busDetailName").value.trim();
    const newLineId = Number($("busDetailLineSelect").value);
    const newLine = getLine(newLineId);

    if (!newName) {
        toolDescription.textContent = "Numer autobusu nie może być pusty.";
        return;
    }

    if (buses.some(item => item.id !== bus.id && item.name === newName)) {
        toolDescription.textContent = "Autobus o takim numerze już istnieje.";
        return;
    }

    if (!newLine || !getRouteInfo(newLine)) {
        toolDescription.textContent = "Wybierz prawidłową linię.";
        return;
    }

    const lineChanged = bus.lineId !== newLineId;

    bus.name = newName;

    if (lineChanged) {
        bus.lineId = newLineId;
        bus.distance = 0;
        bus.direction = 1;
        bus.dwellRemaining = 0;
        bus.nextStopIndex = undefined;
        bus.passengerGroups = [];

        initializeBusStopIndex(bus, getRouteInfo(newLine));
    }

    saveBuses();
    tooltipsDirty = true;
    renderAll();
    openBusDetails(bus.id);

    toolDescription.textContent = "Zapisano zmiany autobusu " + bus.name + ".";
}

function deleteSelectedBus() {
    deleteBusById(selectedBusId);
}

function deleteBusById(id) {
    if (id === null || id === undefined) return;

    const bus = getBus(id);
    if (!bus) return;

    buses = buses.filter(item => item.id !== id);
    selectedBusId = null;

    saveBuses();

    $("busListView").hidden = false;
    $("busDetailView").hidden = true;

    renderAll();

    toolDescription.textContent = "Usunięto autobus " + bus.name + ".";
}

// ==========================================
// PASAŻEROWIE
// ==========================================

function isStopServed(stopId) {
    return lines.some(line => line.stopIds.includes(stopId));
}

function getWaitingPassengerCount(stop) {
    if (!Array.isArray(stop.waitingPassengers)) return 0;

    return stop.waitingPassengers.reduce(
        (total, group) => total + group.count,
        0
    );
}

function getBusPassengerCount(bus) {
    if (!Array.isArray(bus.passengerGroups)) return 0;

    return bus.passengerGroups.reduce(
        (total, group) => total + group.count,
        0
    );
}

function cleanInactiveStopQueues() {
    stops.forEach(stop => {
        if (!isStopServed(stop.id)) {
            stop.waitingPassengers = [];
            stop.passengersGenerated = 0;
            return;
        }

        stop.waitingPassengers = (stop.waitingPassengers || []).filter(group => {
            const line = getLine(group.lineId);

            if (!line) return false;
            if (!line.stopIds.includes(stop.id)) return false;
            if (!line.stopIds.includes(group.destinationStopId)) return false;

            const currentIndex = line.stopIds.indexOf(stop.id);
            const destinationIndex = line.stopIds.indexOf(group.destinationStopId);

            if (group.direction === 1) return destinationIndex > currentIndex;
            if (group.direction === -1) return destinationIndex < currentIndex;

            return false;
        });
    });
}

function addPassengerGroup(groups, lineId, direction, destinationStopId, count) {
    if (count <= 0) return;

    const existing = groups.find(group =>
        group.lineId === lineId &&
        group.direction === direction &&
        group.destinationStopId === destinationStopId
    );

    if (existing) {
        existing.count += count;
    } else {
        groups.push({
            lineId,
            direction,
            destinationStopId,
            count
        });
    }
}

function initializePassengerData() {
    stops.forEach(stop => {
        if (!Array.isArray(stop.waitingPassengers)) {
            stop.waitingPassengers = [];
        }

        if (!Number.isFinite(stop.passengersGenerated)) {
            stop.passengersGenerated = 0;
        }

        stop.waitingPassengers = stop.waitingPassengers.filter(group =>
            group &&
            Number.isFinite(group.lineId) &&
            (group.direction === 1 || group.direction === -1) &&
            Number.isFinite(group.destinationStopId) &&
            Number.isFinite(group.count) &&
            group.count > 0
        );
    });

    buses.forEach(bus => {
        if (!Array.isArray(bus.passengerGroups)) {
            bus.passengerGroups = [];
        }

        if (!Number.isFinite(bus.passengersTransported)) {
            bus.passengersTransported = 0;
        }

        bus.passengerGroups = bus.passengerGroups.filter(group => {
            const line = getLine(group.lineId);

            return (
                group &&
                line &&
                group.lineId === bus.lineId &&
                (group.direction === 1 || group.direction === -1) &&
                Number.isFinite(group.destinationStopId) &&
                line.stopIds.includes(group.destinationStopId) &&
                Number.isFinite(group.count) &&
                group.count > 0
            );
        });
    });

    cleanInactiveStopQueues();
}

function generatePassengers(simDelta) {
    if (nightMode) return;

    stops.forEach(stop => {
        const servingLines = lines.filter(line =>
            line.stopIds.includes(stop.id) &&
            line.stopIds.length >= 2
        );

        if (servingLines.length === 0) {
            stop.waitingPassengers = [];
            stop.passengersGenerated = 0;
            return;
        }

        if (!Number.isFinite(stop.passengersGenerated)) {
            stop.passengersGenerated = 0;
        }

        stop.passengersGenerated += simDelta;

        while (stop.passengersGenerated >= PASSENGER_GENERATION_INTERVAL) {
            stop.passengersGenerated -= PASSENGER_GENERATION_INTERVAL;

            const currentCount = getWaitingPassengerCount(stop);
            const freeSpace = PASSENGER_QUEUE_CAPACITY - currentCount;

            if (freeSpace <= 0) continue;

            const line = servingLines[
                Math.floor(Math.random() * servingLines.length)
            ];

            const currentIndex = line.stopIds.indexOf(stop.id);
            const possibleDirections = [];

            if (currentIndex < line.stopIds.length - 1) possibleDirections.push(1);
            if (currentIndex > 0) possibleDirections.push(-1);

            if (possibleDirections.length === 0) continue;

            const direction = possibleDirections[
                Math.floor(Math.random() * possibleDirections.length)
            ];

            const possibleDestinations = direction === 1
                ? line.stopIds.slice(currentIndex + 1)
                : line.stopIds.slice(0, currentIndex).reverse();

            if (possibleDestinations.length === 0) continue;

            const destinationStopId = possibleDestinations[
                Math.floor(Math.random() * possibleDestinations.length)
            ];

            const generated = Math.min(
                Math.floor(Math.random() * 2) + 1,
                freeSpace
            );

            addPassengerGroup(
                stop.waitingPassengers,
                line.id,
                direction,
                destinationStopId,
                generated
            );

            tooltipsDirty = true;
        }
    });
}

function handlePassengers(bus, stop, departureDirection) {
    if (!stop) return { boarding: 0, alighting: 0 };

    if (!Array.isArray(bus.passengerGroups)) bus.passengerGroups = [];
    if (!Array.isArray(stop.waitingPassengers)) stop.waitingPassengers = [];

    let alighting = 0;

    // Wysiadanie — pasażerowie docierają do celu.
    bus.passengerGroups = bus.passengerGroups.filter(group => {
        if (group.destinationStopId === stop.id) {
            alighting += group.count;
            return false;
        }

        return true;
    });

    bus.passengersTransported = (bus.passengersTransported || 0) + alighting;

    // Wsiadanie — tylko pasażerowie jadący w kierunku autobusu.
    const currentPassengers = getBusPassengerCount(bus);
    const freeSeats = Math.max(0, PASSENGER_CAPACITY - currentPassengers);

    let boarding = 0;

    for (const group of [...stop.waitingPassengers]) {
        if (boarding >= freeSeats) break;

        if (
            group.lineId !== bus.lineId ||
            group.direction !== departureDirection
        ) {
            continue;
        }

        const amount = Math.min(group.count, freeSeats - boarding);
        if (amount <= 0) continue;

        addPassengerGroup(
            bus.passengerGroups,
            group.lineId,
            group.direction,
            group.destinationStopId,
            amount
        );

        group.count -= amount;
        boarding += amount;
    }

    stop.waitingPassengers = stop.waitingPassengers.filter(group => group.count > 0);

    if (boarding > 0 || alighting > 0) {
        tooltipsDirty = true;
    }

    saveStops();
    saveBuses();

    return { boarding, alighting };
}

function updatePassengerTooltips() {
    if (!tooltipsDirty) return;

    stops.forEach(stop => {
        const marker = stopMarkerById.get(stop.id);
        if (marker) {
            marker.setTooltipContent(formatStopTooltip(stop));
        }
    });

    buses.forEach(bus => {
        const marker = busMarkerById.get(bus.id);
        const line = getLine(bus.lineId);
        if (marker && line) {
            marker.setTooltipContent(formatBusTooltip(bus, line));
        }
    });

    tooltipsDirty = false;
}

// ==========================================
// RUCH AUTOBUSÓW I POSTOJE
// ==========================================

function moveBus(bus, simDelta) {
    const line = getLine(bus.lineId);
    if (!line) return;

    const info = getRouteInfo(line);
    if (!info || info.events.length < 2) return;

    const events = info.events;
    const epsilon = 0.5;

    if (!Number.isInteger(bus.nextStopIndex)) {
        initializeBusStopIndex(bus, info);
    }

    if (bus.dwellRemaining > 0) {
        bus.dwellRemaining = Math.max(0, bus.dwellRemaining - simDelta);
        return;
    }

    const movement = BUS_SPEED * simDelta;
    if (movement <= 0) return;

    const oldDistance = bus.distance;
    const newDistance = oldDistance + movement * bus.direction;

    if (bus.direction === 1) {
        while (
            bus.nextStopIndex < events.length &&
            events[bus.nextStopIndex].distance < oldDistance - epsilon
        ) {
            bus.nextStopIndex++;
        }
    } else {
        while (
            bus.nextStopIndex >= 0 &&
            events[bus.nextStopIndex].distance > oldDistance + epsilon
        ) {
            bus.nextStopIndex--;
        }
    }

    const nextStop = events[bus.nextStopIndex];

    if (nextStop) {
        const reached = bus.direction === 1
            ? nextStop.distance >= oldDistance - epsilon &&
              nextStop.distance <= newDistance + epsilon
            : nextStop.distance <= oldDistance + epsilon &&
              nextStop.distance >= newDistance + epsilon;

        if (reached) {
            bus.distance = nextStop.distance;
            const reachedIndex = bus.nextStopIndex;

            // Zmiana kierunku następuje dokładnie na krańcówce.
            if (reachedIndex === events.length - 1) {
                bus.direction = -1;
                bus.nextStopIndex = events.length - 2;
            } else if (reachedIndex === 0) {
                bus.direction = 1;
                bus.nextStopIndex = 1;
            } else {
                bus.nextStopIndex += bus.direction;
            }

            const stop = getStop(events[reachedIndex].stopId);
            const result = handlePassengers(bus, stop, bus.direction);

            bus.dwellRemaining =
                (STOP_DWELL_TIME + (result.boarding + result.alighting) * PASSENGER_BOARDING_TIME) / 1000;

            console.log(
                `Autobus ${bus.name} | ${stop?.name || "?"} | ` +
                `Wsiadło: ${result.boarding} | ` +
                `Wysiadło: ${result.alighting} | ` +
                `W autobusie: ${getBusPassengerCount(bus)}/${PASSENGER_CAPACITY}`
            );

            return;
        }
    }

    bus.distance = Math.max(0, Math.min(newDistance, info.totalDistance));
}

// ==========================================
// PĘTLA SYMULACJI
// ==========================================

function simulationLoop(timestamp) {
    if (!simulationRunning) return;

    if (lastFrameTime === null) {
        lastFrameTime = timestamp;
    }

    const deltaTime = Math.min(
        Math.max((timestamp - lastFrameTime) / 1000, 0),
        0.1
    );

    lastFrameTime = timestamp;

    // PRZERWA NOCNA: 00:00–05:00
    if (nightMode) {
        nightElapsed += deltaTime * 1000;

        const progress = Math.min(nightElapsed / NIGHT_DURATION, 1);
        simulationMinutes = CLOCK_END + progress * (5 * 60);

        if (progress >= 1) {
            nightMode = false;
            nightElapsed = 0;
            simulationMinutes = CLOCK_START;

            updateInterface();
            saveClock();

            toolDescription.textContent =
                "Rozpoczął się nowy dzień. Autobusy ruszają.";
        }

        updateSimulationClock();
        updatePassengerTooltips();

        saveTimer += deltaTime;

        if (saveTimer >= 5) {
            saveBuses();
            saveStops();
            saveClock();
            saveTimer = 0;
        }

        animationFrame = requestAnimationFrame(simulationLoop);
        return;
    }

    // DZIEŃ: 05:00–24:00
    const multiplier = Number(simulationSpeedSelect.value) || 1;
    const simDelta = deltaTime * multiplier;

    const minutesToMidnight = CLOCK_END - simulationMinutes;

    if (simDelta >= minutesToMidnight) {
        simulationMinutes = CLOCK_END;
        nightMode = true;
        nightElapsed = 0;

        updateInterface();
        saveClock();

        toolDescription.textContent =
            "Koniec dnia. Rozpoczyna się przerwa nocna.";

        animationFrame = requestAnimationFrame(simulationLoop);
        return;
    }

    simulationMinutes += simDelta;

    generatePassengers(simDelta);

    buses.forEach(bus => {
        moveBus(bus, simDelta);
    });

    buses.forEach(bus => {
        const line = getLine(bus.lineId);
        if (!line) return;

        const info = getRouteInfo(line);
        if (!info) return;

        const marker = busMarkerById.get(bus.id);
        if (marker) {
            marker.setLatLng(getPointAtDistance(info, bus.distance));
        }
    });

    updateSimulationClock();
    updatePassengerTooltips();

    saveTimer += deltaTime;

    if (saveTimer >= 5) {
        saveBuses();
        saveStops();
        saveClock();
        saveTimer = 0;
    }

    animationFrame = requestAnimationFrame(simulationLoop);
}

// ==========================================
// STEROWANIE SYMULACJĄ
// ==========================================

function toggleSimulation() {
    if (simulationRunning) {
        simulationRunning = false;

        if (animationFrame !== null) {
            cancelAnimationFrame(animationFrame);
            animationFrame = null;
        }

        lastFrameTime = null;
        saveBuses();
        saveStops();
        saveClock();
        updateInterface();

        toolDescription.textContent = "Symulacja została zatrzymana.";
        return;
    }

    if (buses.length === 0) {
        toolDescription.textContent = "Najpierw dodaj przynajmniej jeden autobus.";
        return;
    }

    buses.forEach(bus => {
        const line = getLine(bus.lineId);
        if (!line) return;

        const info = getRouteInfo(line);
        if (!info) return;

        if (!Number.isInteger(bus.nextStopIndex)) {
            initializeBusStopIndex(bus, info);
        }
    });

    simulationRunning = true;
    lastFrameTime = null;

    updateInterface();

    toolDescription.textContent = nightMode
        ? "Trwa przerwa nocna."
        : "Autobusy poruszają się po swoich trasach.";

    animationFrame = requestAnimationFrame(simulationLoop);
}

// ==========================================
// RENDEROWANIE CAŁOŚCI
// ==========================================

function renderAll() {
    renderLines();
    renderStops();
    renderBusLineOptions();
    renderBuses();
    tooltipsDirty = false;
    updateInterface();
}

// ==========================================
// OBSŁUGA PANELI
// ==========================================

function openPanel(panelId) {
    const sidebar = $("toolPanel");
    currentPanel = panelId;

    document.querySelectorAll(".panel-content").forEach(panel => {
        panel.hidden = panel.id !== panelId;
    });

    const titles = {
        stopsPanel: "Przystanki",
        linesPanel: "Linie autobusowe",
        busesPanel: "Autobusy",
        legendPanel: "Legenda mapy",
        simulationPanel: "Symulacja",
        overviewPanel: "Przegląd sieci"
    };

    $("panelTitle").textContent = titles[panelId] || "METROPOLE";
    sidebar.classList.add("open");

    document.querySelectorAll(".tool-button").forEach(button => {
        button.classList.toggle("active", button.dataset.panel === panelId);
    });
}

function togglePanel(panelId) {
    const sidebar = $("toolPanel");

    if (currentPanel === panelId && sidebar.classList.contains("open")) {
        closePanel();
        return;
    }

    openPanel(panelId);
}

function closePanel() {
    currentPanel = null;
    $("toolPanel").classList.remove("open");

    document.querySelectorAll(".tool-button").forEach(button => {
        button.classList.remove("active");
    });
}

document.querySelectorAll("[data-panel]").forEach(button => {
    button.addEventListener("click", () => {
        $("menuPopover").hidden = true;
        togglePanel(button.dataset.panel);
    });
});

$("closePanelButton").addEventListener("click", closePanel);

$("menuButton").addEventListener("click", () => {
    $("menuPopover").hidden = !$("menuPopover").hidden;
});

$("simulationToolbarButton").addEventListener("click", () => {
    if (currentPanel !== "simulationPanel") {
        openPanel("simulationPanel");
    }

    toggleSimulation();
});

document.addEventListener("click", event => {
    if (
        !$("menuPopover").hidden &&
        !event.target.closest("#menuPopover") &&
        !event.target.closest("#menuButton")
    ) {
        $("menuPopover").hidden = true;
    }
});

// ==========================================
// POWROTY Z WIDOKÓW SZCZEGÓŁÓW
// ==========================================

$("backToLinesButton").addEventListener("click", () => {
    if (editingLineRoute) {
        resetRouteEditState();
    }

    $("lineDetailView").hidden = true;
    $("lineListView").hidden = false;
    renderAll();
});

$("backToBusesButton").addEventListener("click", () => {
    $("busDetailView").hidden = true;
    $("busListView").hidden = false;
    renderAll();
});

// ==========================================
// ZDARZENIA EDYCJI
// ==========================================

$("saveLineDetailsButton").addEventListener("click", saveLineDetails);
$("editLineRouteButton").addEventListener("click", startLineRouteEdit);
$("saveLineRouteButton").addEventListener("click", saveLineRouteEdit);
$("cancelLineRouteButton").addEventListener("click", cancelLineRouteEdit);

$("deleteLineDetailButton").addEventListener("click", () => {
    deleteLineById(selectedLineId);
});

$("saveBusDetailsButton").addEventListener("click", saveBusDetails);
$("deleteBusDetailButton").addEventListener("click", () => {
    deleteBusById(selectedBusId);
});

// ==========================================
// OBSŁUGA MAPY
// ==========================================

map.on("click", event => {
    if (addingStops) {
        addStop(event.latlng);
    }
});

// ==========================================
// OBSŁUGA PRZYCISKÓW
// ==========================================

addStopButton.addEventListener("click", toggleAddMode);
deleteStopButton.addEventListener("click", deleteSelectedStop);

createLineButton.addEventListener("click", startLineCreation);
finishLineButton.addEventListener("click", finishLineCreation);
cancelLineButton.addEventListener("click", cancelLineCreation);
deleteLineButton.addEventListener("click", deleteSelectedLine);

addBusButton.addEventListener("click", addBus);
deleteBusButton.addEventListener("click", deleteSelectedBus);

simulationButton.addEventListener("click", toggleSimulation);
busLineSelect.addEventListener("change", updateInterface);

// ==========================================
// START APLIKACJI
// ==========================================

async function startGame() {
    loadData();
    initializePassengerData();

    renderAll();

    toolDescription.textContent = "Wczytuję dane miasta i sprawdzam trasy...";

    await recalculateMissingRoutes();

    routeCache.clear();
    renderAll();

    saveAllState();

    toolDescription.textContent =
        "Gotowe. Wybierz narzędzie z paska po lewej stronie.";
}

startGame();

console.log("METROPOLE 2.4 — system uruchomiony.");
