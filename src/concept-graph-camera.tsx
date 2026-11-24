import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import './concept-graph-camera.css';

const zoomStep = 1.25;
const minimumZoom = 0.2;
const maximumZoom = 2.5;
const zoomTolerance = 0.001;
const minimumViewportHeight = 160;

interface Point {
  x: number;
  y: number;
}

interface Drag {
  pointerId: number;
  pointer: Point;
  scroll: Point;
  desktopZoom: number;
}

function viewportCenter(viewport: HTMLElement, desktopZoom: number): Point {
  const rect = viewport.getBoundingClientRect();
  return {
    x: rect.left + (viewport.clientLeft + viewport.clientWidth / 2) * desktopZoom,
    y: rect.top + (viewport.clientTop + viewport.clientHeight / 2) * desktopZoom,
  };
}

function canvasAnchor(viewport: HTMLElement, canvas: HTMLElement, scale: number): Point {
  const desktopZoom = viewport.currentCSSZoom || 1;
  const center = viewportCenter(viewport, desktopZoom);
  const rect = canvas.getBoundingClientRect();
  const x = rect.width <= viewport.clientWidth * desktopZoom ? rect.width / 2 : center.x - rect.left;
  const y = rect.height <= viewport.clientHeight * desktopZoom ? rect.height / 2 : center.y - rect.top;
  return { x: x / (scale * desktopZoom), y: y / (scale * desktopZoom) };
}

export function useConceptGraphCamera({ width, height, focusKey }: {
  width: number;
  height: number;
  focusKey?: string;
}) {
  const viewportRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [fitScale, setFitScale] = useState(1);
  const [panning, setPanning] = useState(false);
  const automaticFit = useRef(true);
  const priorFocus = useRef(focusKey);
  const pendingAnchor = useRef<Point | undefined>(undefined);
  const drag = useRef<Drag | undefined>(undefined);
  const lowerLimit = Math.min(fitScale, minimumZoom);

  const measureFit = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    const pane = viewport.closest<HTMLElement>('.gyld-view');
    if (pane && pane.clientHeight > 0) {
      const zoom = viewport.currentCSSZoom || 1;
      const offset = (viewport.getBoundingClientRect().top - pane.getBoundingClientRect().top) / zoom + pane.scrollTop;
      const maximumHeight = Math.max(minimumViewportHeight, Math.floor(pane.clientHeight - offset - 8));
      viewport.style.maxBlockSize = `${maximumHeight}px`;
    }
    if (viewport.clientWidth <= 2 || viewport.clientHeight <= 2) {
      return;
    }
    const fontSize = Number.parseFloat(getComputedStyle(viewport).fontSize);
    if (!(fontSize > 0 && width > 0 && height > 0)) {
      return;
    }
    const fitted = Math.min(1, (viewport.clientWidth - 2) / (width * fontSize),
      (viewport.clientHeight - 2) / (height * fontSize));
    setFitScale(fitted);
    if (automaticFit.current) {
      pendingAnchor.current = undefined;
      setScale(fitted);
      viewport.scrollTo(0, 0);
    }
  }, [width, height]);

  useLayoutEffect(() => {
    if (focusKey !== priorFocus.current) {
      priorFocus.current = focusKey;
      automaticFit.current = true;
    }
    measureFit();
    const viewport = viewportRef.current;
    if (viewport) {
      const observer = new ResizeObserver(measureFit);
      observer.observe(viewport);
      const pane = viewport.closest('.gyld-view');
      if (pane) {
        observer.observe(pane);
      }
      if (canvasRef.current) {
        observer.observe(canvasRef.current);
      }
      return () => observer.disconnect();
    }
  }, [focusKey, measureFit]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    const anchor = pendingAnchor.current;
    if (anchor && viewport && canvas) {
      pendingAnchor.current = undefined;
      const desktopZoom = viewport.currentCSSZoom || 1;
      const center = viewportCenter(viewport, desktopZoom);
      const rect = canvas.getBoundingClientRect();
      viewport.scrollBy(
        (rect.left + anchor.x * scale * desktopZoom - center.x) / desktopZoom,
        (rect.top + anchor.y * scale * desktopZoom - center.y) / desktopZoom,
      );
    }
  }, [scale]);

  function fit() {
    automaticFit.current = true;
    measureFit();
  }

  function zoom(factor: number) {
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    const next = Math.max(lowerLimit, Math.min(maximumZoom, scale * factor));
    if (!viewport || Math.abs(next - scale) < zoomTolerance) {
      return;
    }
    automaticFit.current = false;
    pendingAnchor.current = canvas ? canvasAnchor(viewport, canvas, scale) : undefined;
    setScale(next);
  }

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    const viewport = event.currentTarget;
    const desktopZoom = viewport.currentCSSZoom || 1;
    const rect = viewport.getBoundingClientRect();
    const withinClientArea = event.clientX < rect.left + (viewport.clientLeft + viewport.clientWidth) * desktopZoom
      && event.clientY < rect.top + (viewport.clientTop + viewport.clientHeight) * desktopZoom;
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || !withinClientArea
      || (event.target instanceof Element && event.target.closest('button, a, input, select, textarea'))
      || (viewport.scrollWidth <= viewport.clientWidth && viewport.scrollHeight <= viewport.clientHeight)) {
      return;
    }
    event.preventDefault();
    automaticFit.current = false;
    drag.current = {
      pointerId: event.pointerId,
      pointer: { x: event.clientX, y: event.clientY },
      scroll: { x: viewport.scrollLeft, y: viewport.scrollTop },
      desktopZoom,
    };
    viewport.setPointerCapture(event.pointerId);
    setPanning(true);
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const start = drag.current;
    if (start && event.pointerId === start.pointerId) {
      event.currentTarget.scrollTo(
        start.scroll.x - (event.clientX - start.pointer.x) / start.desktopZoom,
        start.scroll.y - (event.clientY - start.pointer.y) / start.desktopZoom,
      );
    }
  }

  function endPan(event: PointerEvent<HTMLElement>) {
    if (event.pointerId === drag.current?.pointerId) {
      drag.current = undefined;
      setPanning(false);
    }
  }

  return {
    viewportRef, canvasRef, scale, fit,
    canZoomIn: scale < maximumZoom - zoomTolerance,
    canZoomOut: scale > lowerLimit + zoomTolerance,
    zoomIn: () => zoom(zoomStep),
    zoomOut: () => zoom(1 / zoomStep),
    viewportHandlers: {
      'data-graph-panning': panning ? 'true' : undefined,
      onPointerDown, onPointerMove, onPointerUp: endPan, onPointerCancel: endPan, onLostPointerCapture: endPan,
    },
  };
}

export function ConceptGraphCameraControls({ camera }: {
  camera: ReturnType<typeof useConceptGraphCamera>;
}) {
  return (
    <div className="gyld-concept-camera" role="group" aria-label="Graph zoom">
      <button type="button" title="Zoom out" aria-label="Zoom out" onClick={camera.zoomOut} disabled={!camera.canZoomOut}>−</button>
      <output aria-label="Graph zoom level">{Math.max(1, Math.round(camera.scale * 100))}%</output>
      <button type="button" title="Zoom in" aria-label="Zoom in" onClick={camera.zoomIn} disabled={!camera.canZoomIn}>+</button>
      <button type="button" onClick={camera.fit}>Fit graph</button>
    </div>
  );
}
