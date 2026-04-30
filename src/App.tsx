import { useEffect, useMemo, useRef, useState } from 'react';
import { Circle, CircleMarker, MapContainer, TileLayer, useMap } from 'react-leaflet';
import type { LatLngTuple } from 'leaflet';

type FogCell = {
  lat: number;
  lng: number;
  count: number;
  lastSeen: number;
};

type SavedState = {
  cells: FogCell[];
  center: LatLngTuple;
  zoom: number;
};

const STORAGE_KEY = 'mapexplore.fog-state.v2';
const CELL_SIZE = 0.00003;
const DEFAULT_CENTER: LatLngTuple = [40.4093, 49.8671];
const DEFAULT_ZOOM = 15;
const MAX_ACCURACY_METERS = 20;
const MIN_WALK_DISTANCE_METERS = 2;
const PATH_STEP_METERS = 2;
const REVEAL_RADIUS_METERS = 20;

function hashCell(value: number) {
  return Math.round(value / CELL_SIZE) * CELL_SIZE;
}

function getCellKey(lat: number, lng: number) {
  return `${hashCell(lat).toFixed(6)}:${hashCell(lng).toFixed(6)}`;
}

function toRad(value: number) {
  return (value * Math.PI) / 180;
}

function getDistanceMeters(a: LatLngTuple, b: LatLngTuple) {
  const earthRadius = 6371000;
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);

  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);

  return 2 * earthRadius * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function interpolatePosition(a: LatLngTuple, b: LatLngTuple, t: number): LatLngTuple {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function loadState(): SavedState {
  if (typeof window === 'undefined') {
    return { cells: [], center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM };
  }

  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    return { cells: [], center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<SavedState>;
    return {
      cells: Array.isArray(parsed.cells) ? parsed.cells : [],
      center: Array.isArray(parsed.center) && parsed.center.length === 2 ? (parsed.center as LatLngTuple) : DEFAULT_CENTER,
      zoom: typeof parsed.zoom === 'number' ? parsed.zoom : DEFAULT_ZOOM,
    };
  } catch {
    return { cells: [], center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM };
  }
}

function saveState(state: SavedState) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function ViewSync({ center, zoom }: { center: LatLngTuple; zoom: number }) {
  const map = useMap();

  useEffect(() => {
    map.setView(center, zoom, { animate: false });
  }, [center, zoom, map]);

  return null;
}

function FogCanvas({ cells, currentPosition }: { cells: FogCell[]; currentPosition: LatLngTuple }) {
  const map = useMap();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const resize = () => {
      const size = map.getSize();
      const pixelRatio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(size.x * pixelRatio));
      canvas.height = Math.max(1, Math.round(size.y * pixelRatio));
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;

      const context = canvas.getContext('2d');
      if (!context) {
        return;
      }

      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, size.x, size.y);
      context.fillStyle = 'rgba(2, 6, 23, 0.92)';
      context.fillRect(0, 0, size.x, size.y);
      context.globalCompositeOperation = 'destination-out';

      // Clear walked cells
      for (const cell of cells) {
        const point = map.latLngToContainerPoint([cell.lat, cell.lng]);
        const metersPerPixel =
          (156543.03392 * Math.cos((cell.lat * Math.PI) / 180)) /
          Math.pow(2, map.getZoom());
        const radius = Math.max(2, REVEAL_RADIUS_METERS / Math.max(0.0001, metersPerPixel));
        const innerRadius = Math.max(1, radius * 0.25);
        const gradient = context.createRadialGradient(point.x, point.y, innerRadius, point.x, point.y, radius);
        gradient.addColorStop(0, 'rgba(0, 0, 0, 1)');
        gradient.addColorStop(0.55, 'rgba(0, 0, 0, 0.85)');
        gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
        context.fillStyle = gradient;
        context.beginPath();
        context.arc(point.x, point.y, radius, 0, Math.PI * 2);
        context.fill();
      }

      // Clear live 5-meter radius around current position
      const currentPoint = map.latLngToContainerPoint(currentPosition);
      const currentMetersPerPixel =
        (156543.03392 * Math.cos((currentPosition[0] * Math.PI) / 180)) /
        Math.pow(2, map.getZoom());
      const currentRadius = Math.max(2, REVEAL_RADIUS_METERS / Math.max(0.0001, currentMetersPerPixel));
      const currentInnerRadius = Math.max(1, currentRadius * 0.25);
      const liveGradient = context.createRadialGradient(
        currentPoint.x,
        currentPoint.y,
        currentInnerRadius,
        currentPoint.x,
        currentPoint.y,
        currentRadius,
      );
      liveGradient.addColorStop(0, 'rgba(0, 0, 0, 1)');
      liveGradient.addColorStop(0.55, 'rgba(0, 0, 0, 0.85)');
      liveGradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
      context.fillStyle = liveGradient;
      context.beginPath();
      context.arc(currentPoint.x, currentPoint.y, currentRadius, 0, Math.PI * 2);
      context.fill();

      context.globalCompositeOperation = 'source-over';
    };

    resize();
    map.on('move zoom resize', resize);

    return () => {
      map.off('move zoom resize', resize);
    };
  }, [cells, map, currentPosition]);

  return <canvas ref={canvasRef} className="fog-canvas" aria-hidden="true" />;
}

export function App() {
  const [state, setState] = useState<SavedState>(() => loadState());
  const [position, setPosition] = useState<LatLngTuple>(state.center);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [tracking, setTracking] = useState(false);
  const [status, setStatus] = useState<'idle' | 'locating' | 'ready' | 'error'>('idle');
  const [message, setMessage] = useState('Start tracking and fog clears in a 20-meter radius around you.');
  const watchIdRef = useRef<number | null>(null);
  const lastRevealedPositionRef = useRef<LatLngTuple | null>(null);

  useEffect(() => {
    saveState(state);
  }, [state]);

  useEffect(() => {
    if (!navigator.geolocation) {
      setStatus('error');
      setMessage('This browser does not support geolocation.');
    }
  }, []);

  const discoveredCount = state.cells.length;
  const progressText = useMemo(() => {
    if (discoveredCount === 0) return 'No fog cleared yet';
    if (discoveredCount === 1) return '1 area unlocked';
    return `${discoveredCount} areas unlocked`;
  }, [discoveredCount]);

  const revealArea = (lat: number, lng: number) => {
    const key = getCellKey(lat, lng);
    setState((current) => {
      const existingIndex = current.cells.findIndex((cell) => getCellKey(cell.lat, cell.lng) === key);
      const nextCells = [...current.cells];

      if (existingIndex >= 0) {
        nextCells[existingIndex] = {
          ...nextCells[existingIndex],
          count: nextCells[existingIndex].count + 1,
          lastSeen: Date.now(),
        };
      } else {
        nextCells.push({ lat: hashCell(lat), lng: hashCell(lng), count: 1, lastSeen: Date.now() });
      }

      return {
        ...current,
        cells: nextCells,
      };
    });
  };

  const revealBetween = (from: LatLngTuple, to: LatLngTuple) => {
    const distance = getDistanceMeters(from, to);
    if (distance < MIN_WALK_DISTANCE_METERS) {
      return false;
    }

    const steps = Math.max(1, Math.ceil(distance / PATH_STEP_METERS));
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const point = interpolatePosition(from, to, t);
      revealArea(point[0], point[1]);
    }

    return true;
  };

  const stopTracking = () => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setTracking(false);
    setStatus('idle');
    setMessage('Tracking paused. Resume to continue clearing fog while you walk.');
  };

  const startTracking = () => {
    setStatus('locating');
    setMessage('Requesting your location...');

    const watchId = navigator.geolocation.watchPosition(
      (currentPosition) => {
        const nextPosition: LatLngTuple = [currentPosition.coords.latitude, currentPosition.coords.longitude];
        const nextAccuracy = currentPosition.coords.accuracy;

        setPosition(nextPosition);
        setAccuracy(nextAccuracy);
        setStatus('ready');
        setTracking(true);

        setState((current) => ({
          ...current,
          center: nextPosition,
          zoom: Math.max(current.zoom, 17),
        }));

        if (nextAccuracy > MAX_ACCURACY_METERS) {
          setMessage(`GPS accuracy is weak (${Math.round(nextAccuracy)}m). Move to open sky to reveal precisely.`);
          return;
        }

        const previous = lastRevealedPositionRef.current;
        if (!previous) {
          revealArea(nextPosition[0], nextPosition[1]);
          lastRevealedPositionRef.current = nextPosition;
          setMessage('Live tracking active. Fog now clears only where you walk.');
          return;
        }

        const revealed = revealBetween(previous, nextPosition);
        if (revealed) {
          lastRevealedPositionRef.current = nextPosition;
        }
        setMessage('Tracking active. Fog clears in a 20-meter radius as you walk.');
      },
      () => {
        setStatus('error');
        setTracking(false);
        setMessage('Location access was denied. Enable GPS permissions to track your walk.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );

    watchIdRef.current = watchId;
  };

  const resetProgress = () => {
    setState({ cells: [], center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM });
    setPosition(DEFAULT_CENTER);
    setAccuracy(null);
    lastRevealedPositionRef.current = null;
    setStatus('idle');
    setMessage('Progress cleared. Start exploring again to reveal the fog.');
    window.localStorage.removeItem(STORAGE_KEY);
  };

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  return (
    <div className="app-shell">
      <aside className="panel">
        <div>
          <p className="eyebrow">MapExplore</p>
          <h1>Turn real walking into a living fog-of-war map.</h1>
          <p className="lede">Your path is remembered locally. As you move, explored tiles stay visible and the unseen world remains hidden.</p>
        </div>

        <div className="stats">
          <div>
            <span>Status</span>
            <strong>{status}</strong>
          </div>
          <div>
            <span>Exploration</span>
            <strong>{progressText}</strong>
          </div>
        </div>

        <p className="message">{message}</p>

        <div className="actions">
          {tracking ? (
            <button type="button" onClick={stopTracking}>Stop tracking</button>
          ) : (
            <button type="button" onClick={startTracking}>Start tracking</button>
          )}
          <button type="button" className="secondary" onClick={resetProgress}>Reset map</button>
        </div>

        <div className="notes">
          <p>How it works</p>
          <ul>
            <li>GPS tracks your live position.</li>
            <li>Fog clears in a 20-meter radius around you.</li>
            <li>Walked paths are saved locally.</li>
          </ul>
        </div>
      </aside>

      <main className="map-frame">
        <MapContainer center={position} zoom={state.zoom} className="map" scrollWheelZoom>
          <TileLayer
            attribution='&copy; OpenStreetMap contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <ViewSync center={position} zoom={state.zoom} />
          <FogCanvas cells={state.cells} currentPosition={position} />
        </MapContainer>
      </main>
    </div>
  );
}