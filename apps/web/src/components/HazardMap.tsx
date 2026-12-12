import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { API_URL } from '../lib/offlineQueue';

export interface RouteOverlay {
  accessibleGeometry: { type: 'LineString'; coordinates: number[][] };
  shortestGeometry: { type: 'LineString'; coordinates: number[][] };
}

interface HazardMapProps {
  tileVersion: number;
  routeOverlay: RouteOverlay | null;
}

const HOWARD_CENTER: [number, number] = [-77.0209, 38.9227];

export function HazardMap({ tileVersion, routeOverlay }: HazardMapProps) {
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);

  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: mapDivRef.current,
      style: {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '&copy; OpenStreetMap contributors'
          },
          hazards_mvt: {
            type: 'vector',
            tiles: [`${API_URL}/tiles/hazards/{z}/{x}/{y}.mvt?v=${tileVersion}`],
            minzoom: 12,
            maxzoom: 18
          }
        },
        layers: [
          {
            id: 'osm-streets',
            type: 'raster',
            source: 'osm',
            paint: { 'raster-brightness-max': 0.78, 'raster-saturation': -0.25 }
          },
          {
            id: 'hazards-dots',
            type: 'circle',
            source: 'hazards_mvt',
            'source-layer': 'hazards',
            paint: {
              'circle-radius': ['interpolate', ['linear'], ['get', 'severity'], 1, 6, 5, 11],
              'circle-color': [
                'match',
                ['get', 'hazard_class'],
                'curb_ramp_missing', '#ef4444',
                'curb_ramp_damaged', '#f97316',
                'tactile_paving_damaged', '#eab308',
                'sidewalk_obstruction', '#ec4899',
                'surface_heave', '#a855f7',
                '#ef4444'
              ],
              'circle-stroke-width': 2,
              'circle-stroke-color': '#ffffff'
            }
          }
        ]
      },
      center: HOWARD_CENTER,
      zoom: 15.5
    });

    map.addControl(new maplibregl.NavigationControl(), 'top-right');

    map.on('load', () => {
      map.addSource('route-shortest', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addSource('route-safe', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

      map.addLayer({
        id: 'route-shortest-line',
        type: 'line',
        source: 'route-shortest',
        paint: { 'line-color': '#94a3b8', 'line-width': 4, 'line-dasharray': [2, 2] }
      });

      map.addLayer({
        id: 'route-safe-line',
        type: 'line',
        source: 'route-safe',
        paint: { 'line-color': '#10b981', 'line-width': 6 }
      });
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const src = map.getSource('hazards_mvt') as maplibregl.VectorTileSource | undefined;
    src?.setTiles([`${API_URL}/tiles/hazards/{z}/{x}/{y}.mvt?v=${tileVersion}`]);
  }, [tileVersion]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const safeSrc = map.getSource('route-safe') as maplibregl.GeoJSONSource | undefined;
    const shortSrc = map.getSource('route-shortest') as maplibregl.GeoJSONSource | undefined;
    if (!safeSrc || !shortSrc) return;

    if (!routeOverlay) {
      safeSrc.setData({ type: 'FeatureCollection', features: [] });
      shortSrc.setData({ type: 'FeatureCollection', features: [] });
      return;
    }

    shortSrc.setData({ type: 'Feature', properties: {}, geometry: routeOverlay.shortestGeometry });
    safeSrc.setData({ type: 'Feature', properties: {}, geometry: routeOverlay.accessibleGeometry });
  }, [routeOverlay]);

  return (
    <div className="map-box" role="region" aria-label="Interactive PostGIS vector tile hazard map">
      <div ref={mapDivRef} className="map-canvas" />
      <div className="map-legend">
        <span><strong style={{ color: '#10b981' }}>━━</strong> Safe Route</span>
        <span><strong style={{ color: '#94a3b8' }}>- -</strong> Shortest Walk</span>
        <span><strong style={{ color: '#ef4444' }}>●</strong> Missing Curb Ramp</span>
        <span><strong style={{ color: '#eab308' }}>●</strong> Broken Tactile Domes</span>
      </div>
    </div>
  );
}
