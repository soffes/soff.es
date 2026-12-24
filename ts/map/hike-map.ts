// The live map on `/hike`: our own tiles, with the trail drawn over them the
// way the app draws it. Until it has loaded, and whenever it can't, the page's
// drawing of the trail is what shows.
import "maplibre-gl/dist/maplibre-gl.css";
import {
  LngLatBounds,
  Map as MapLibreMap,
  addProtocol,
  setWorkerUrl,
  type LngLatBoundsLike,
} from "maplibre-gl";
import { PMTiles } from "pmtiles";

type Point = [number, number];

interface HikeMap {
  tiles: string;
  dark_tiles: string | null;
  walked: Point[];
  ahead: Point[];
  here: Point | null;
  nearby: [number, number, number, number] | null;
  dots: { id: string; kind: string; point: Point }[];
}

// The paper is the tiles' own, for where there's no tile.
const LIGHT = { paper: "#f6f3ea", walked: "#16682a", ahead: "#787878" };
const DARK = { paper: "#2e3135", walked: "#3fae5c", ahead: "#b9bac2" };
// More on the right, to keep the trail out from under the buttons.
const PADDING = { top: 32, bottom: 32, left: 32, right: 76 };

const line = (coordinates: Point[]) => ({
  type: "geojson" as const,
  data: {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "LineString" as const, coordinates },
  },
});

const points = (features: { point: Point; [key: string]: unknown }[]) => ({
  type: "geojson" as const,
  data: {
    type: "FeatureCollection" as const,
    features: features.map(({ point, ...properties }) => ({
      type: "Feature" as const,
      properties,
      geometry: { type: "Point" as const, coordinates: point },
    })),
  },
});

function start(card: HTMLElement, container: HTMLElement, hike: HikeMap) {
  const light = new PMTiles(hike.tiles);
  const dark = hike.dark_tiles ? new PMTiles(hike.dark_tiles) : null;
  const darkMode = matchMedia("(prefers-color-scheme: dark)");
  const isDark = () => dark !== null && darkMode.matches;

  addProtocol("trail", async ({ url }, abort) => {
    const [z, x, y] = url.split("/").slice(-3).map(Number);
    const archive = dark && url.startsWith("trail://dark/") ? dark : light;
    const tile = await archive.getZxy(z, x, y, abort.signal);
    // The tiles only follow the trail. An error, rather than an empty tile,
    // has the map enlarge a wider one, which covers more ground.
    if (!tile) throw new Error("No tile here");
    return { data: tile.data };
  });

  const wholeTrail = [...hike.walked, ...hike.ahead].reduce(
    (bounds, point) => bounds.extend(point),
    new LngLatBounds(),
  );
  const nearbyInput = card.querySelector<HTMLInputElement>("#map-nearby");
  const bounds = (): LngLatBoundsLike =>
    nearbyInput?.checked && hike.nearby ? hike.nearby : wholeTrail;

  const isStartOrStop = ["in", ["get", "kind"], ["literal", ["start", "stop"]]];
  const round = { "line-cap": "round", "line-join": "round" } as const;

  function style() {
    const colors = isDark() ? DARK : LIGHT;
    card.classList.toggle("is-dark", isDark());
    return {
      version: 8,
      sources: {
        tiles: {
          type: "raster",
          tiles: [`trail://${isDark() ? "dark" : "light"}/{z}/{x}/{y}`],
          // They're 512 pixels, to be sharp on a phone, but each is meant to
          // be seen at 256.
          tileSize: 256,
          maxzoom: 15,
        },
        ahead: line(hike.ahead),
        walked: line(hike.walked),
        dots: points(hike.dots),
        here: points(hike.here ? [{ point: hike.here }] : []),
      },
      layers: [
        {
          id: "paper",
          type: "background",
          paint: { "background-color": colors.paper },
        },
        { id: "tiles", type: "raster", source: "tiles" },
        {
          id: "ahead",
          type: "line",
          source: "ahead",
          layout: round,
          paint: { "line-color": colors.ahead, "line-width": 3 },
        },
        {
          id: "walked",
          type: "line",
          source: "walked",
          layout: round,
          paint: { "line-color": colors.walked, "line-width": 4 },
        },
        {
          id: "dots",
          type: "circle",
          source: "dots",
          // Further out they'd bunch up.
          minzoom: 7,
          paint: {
            "circle-color": ["case", isStartOrStop, colors.walked, "#fff"],
            "circle-radius": ["case", isStartOrStop, 3.5, 1.5],
            "circle-stroke-color": "#fff",
            "circle-stroke-width": ["case", isStartOrStop, 1.5, 0],
          },
        },
        // Where the hiker had got to, at the end of the walked part. Not the blue
        // that maps use for the reader's own location.
        {
          id: "here",
          type: "circle",
          source: "here",
          paint: {
            "circle-color": colors.walked,
            "circle-radius": 7,
            "circle-stroke-color": "#fff",
            "circle-stroke-width": 2.5,
          },
        },
      ],
    } as never;
  }

  const map = new MapLibreMap({
    container,
    bounds: bounds(),
    fitBoundsOptions: { padding: PADDING },
    maxZoom: 16,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    // Scrolling the page past the map scrolls the page. With a mouse, drag to
    // move the map; with a finger, use two.
    scrollZoom: false,
    dragPan: !matchMedia("(pointer: coarse)").matches,
    style: style(),
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();

  darkMode.addEventListener("change", () => map.setStyle(style()));
  map.once("load", () => card.classList.add("is-live"));
  // Missing tiles are expected, away from the trail.
  map.on("error", () => {});

  card.querySelectorAll('input[name="map"]').forEach((input) => {
    input.addEventListener("change", () => {
      map.fitBounds(bounds(), { padding: PADDING });
    });
  });

  card.querySelector(".zoom-in")?.addEventListener("click", () => map.zoomIn());
  card
    .querySelector(".zoom-out")
    ?.addEventListener("click", () => map.zoomOut());

  // The dots are small, so anywhere near one counts.
  const dotNear = ({ x, y }: { x: number; y: number }) => {
    if (!map.getLayer("dots")) return undefined;
    const reach = 10;
    const found = map.queryRenderedFeatures(
      [
        [x - reach, y - reach],
        [x + reach, y + reach],
      ],
      { layers: ["dots"] },
    );
    return found[0]?.properties.id as string | undefined;
  };
  map.on("click", ({ point }) => {
    const id = dotNear(point);
    if (id) location.hash = id;
  });
  map.on("mousemove", ({ point }) => {
    map.getCanvas().style.cursor = dotNear(point) ? "pointer" : "";
  });
}

const script = document.querySelector<HTMLScriptElement>("script[data-worker]");
const data = document.getElementById("hike-map");
const card = document.querySelector<HTMLElement>(".hike .map");
const container = card?.querySelector<HTMLElement>(".live");

if (script?.dataset.worker && data?.textContent && card && container) {
  setWorkerUrl(new URL(script.dataset.worker, location.href).href);
  start(card, container, JSON.parse(data.textContent) as HikeMap);
}
