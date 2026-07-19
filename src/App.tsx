import React, { useState, useEffect, useRef } from 'react';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import importedBrushesData from './imported_brushes.json';

interface BrushPreset {
  name: string;
  size: number;
  opacity: number;
  hardness: number;
  filename: string;
}

interface Guide { axis: 'x' | 'y'; pos: number; }
interface TransformState {
  isActive: boolean;
  sourceLayerId: string | null;
  transformPixels: HTMLCanvasElement | null;
  originalLayerBackup: HTMLCanvasElement | null;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  activeHandle: string | null;
}

interface Layer {
  id: string;
  name: string;
  type: 'layer' | 'group';
  parentId: string | null;
  expanded?: boolean;
  clipped: boolean;
  locked: boolean;
  visible: boolean;
  opacity: number;
  blendMode: GlobalCompositeOperation;
  isScreentone: boolean;
  screentoneDensity: number;
  screentoneAngle: number;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

interface ComicPanel {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface SpeechBubble {
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  tailX: number;
  tailY: number;
  shape: 'ellipse' | 'rect';
  fontSize: number;
}

interface Palette {
  name: string;
  colors: string[];
}

interface Page {
  id: string;
  name: string;
  layers: Layer[];
  panels: ComicPanel[];
  bubbles: SpeechBubble[];
  gutterSize: number;
  thumbnailUrl: string;
}

// Helper color space conversions
const hsvToRgb = (h: number, s: number, v: number) => {
  s /= 100;
  v /= 100;
  const k = (n: number) => (n + h / 60) % 6;
  const f = (n: number) => v - v * s * Math.max(0, Math.min(k(n), 4 - k(n), 1));
  return {
    r: Math.round(255 * f(5)),
    g: Math.round(255 * f(3)),
    b: Math.round(255 * f(1))
  };
};

const rgbToHsv = (r: number, g: number, b: number) => {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return {
    h: Math.round(h * 360),
    s: Math.round(max === 0 ? 0 : (d / max) * 100),
    v: Math.round(max * 100)
  };
};

const rgbToHex = (r: number, g: number, b: number) => {
  return "#" + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
};

const hexToRgb = (hex: string) => {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result ? {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16)
  } : { r: 0, g: 0, b: 0 };
};

// IndexedDB Helper Functions for Crash Recovery
const storeAutosaveInDB = (state: any) => {
  const request = indexedDB.open('SloppaintyRecoveryDB', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('recovery', { keyPath: 'id' });
  };
  request.onsuccess = () => {
    const db = request.result;
    const tx = db.transaction('recovery', 'readwrite');
    tx.objectStore('recovery').put({ id: 'autosave', data: state, timestamp: Date.now() });
  };
};

const getAutosaveFromDB = (callback: (data: any) => void) => {
  const request = indexedDB.open('SloppaintyRecoveryDB', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('recovery', { keyPath: 'id' });
  };
  request.onsuccess = () => {
    const db = request.result;
    const tx = db.transaction('recovery', 'readonly');
    const getReq = tx.objectStore('recovery').get('autosave');
    getReq.onsuccess = () => {
      callback(getReq.result);
    };
  };
};

const clearAutosaveInDB = () => {
  const request = indexedDB.open('SloppaintyRecoveryDB', 1);
  request.onsuccess = () => {
    const db = request.result;
    const tx = db.transaction('recovery', 'readwrite');
    tx.objectStore('recovery').delete('autosave');
  };
};


const Tooltip = ({ text, shortcut, children, position = 'right' }: { text: string, shortcut?: string, children: React.ReactNode, position?: 'right' | 'top' }) => {
  return (
    <div className="relative group/tooltip flex items-center justify-center">
      {children}
      <div className={`absolute ${position === 'right' ? 'left-full ml-3 top-1/2 -translate-y-1/2' : 'bottom-full mb-2 left-1/2 -translate-x-1/2'} opacity-0 group-hover/tooltip:opacity-100 pointer-events-none bg-[#1a1a20] border border-[#3a3a42] text-white text-[10px] p-2 rounded shadow-xl whitespace-nowrap z-50 transition-opacity flex items-center space-x-2`}>
        <span className="font-semibold">{text}</span>
        {shortcut && <kbd className="bg-[#2a2a35] px-1.5 py-0.5 rounded text-[#a29bfe] font-mono border border-[#3a3a42] uppercase">{shortcut}</kbd>}
      </div>
    </div>
  );
};

export default function App() {
  // Tools: brush, eraser, select, lasso, fill, panel, bubble, eyedropper
  const [activeTool, setActiveTool] = useState<'brush' | 'eraser' | 'select' | 'lasso' | 'fill' | 'panel' | 'bubble' | 'eyedropper' | 'transform'>('brush');
  const [transformState, setTransformState] = useState<TransformState>({
    isActive: false, sourceLayerId: null, transformPixels: null, originalLayerBackup: null,
    x: 0, y: 0, width: 0, height: 0, scaleX: 1, scaleY: 1, rotation: 0, flipH: false, flipV: false, activeHandle: null
  });

  
  // Viewport (Zoom, Pan, Rotation)
  const [scale, setScale] = useState<number>(0.8);
  const [panX, setPanX] = useState<number>(300);
  const [panY, setPanY] = useState<number>(100);
  const [rotation, setRotation] = useState<number>(0);
  const [isPanning, setIsPanning] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const panStart = useRef({ x: 0, y: 0 });
  const rotateStartAngle = useRef<number>(0);

  // Brush settings
  const [brushSize, setBrushSize] = useState<number>(20);
  const [brushOpacity, setBrushOpacity] = useState<number>(1.0);
  const [brushHardness, setBrushHardness] = useState<number>(0.8);
  const [brushExponent, setBrushExponent] = useState<number>(1.0);
  const [brushBlendMode, setBrushBlendMode] = useState<GlobalCompositeOperation>('source-over');
  const [brushTexture, setBrushTexture] = useState<string>(''); 
  const [brushTextureImage, setBrushTextureImage] = useState<HTMLImageElement | null>(null);

  // --- Clip Studio Paint Distinctive Features ---
  const [stabilization, setStabilization] = useState<number>(8); 
  
  // Foreground/Background Dual Swatch
  const [primaryColor, setPrimaryColor] = useState<string>('#000000');
  const [secondaryColor, setSecondaryColor] = useState<string>('#ffffff');
  const [activeColorSlot, setActiveColorSlot] = useState<'primary' | 'secondary'>('primary');
  
  // Synced HSV Values
  const [hsvH, setHsvH] = useState<number>(0);
  const [hsvS, setHsvS] = useState<number>(0);
  const [hsvV, setHsvV] = useState<number>(0);

  // Synced RGB Values
  const [rgbR, setRgbR] = useState<number>(0);
  const [rgbG, setRgbG] = useState<number>(0);
  const [rgbB, setRgbB] = useState<number>(0);

  // Palette states
  const [palettes, setPalettes] = useState<Palette[]>([
    {
      name: 'Manga Studio',
      colors: ['#000000', '#ffffff', '#333333', '#666666', '#999999', '#cccccc', '#ff3838', '#3ae374', '#17c0eb', '#fff200']
    }
  ]);
  const [activePaletteIndex, setActivePaletteIndex] = useState<number>(0);

  const [isSprayMode, setIsSprayMode] = useState<boolean>(false); 
  const [sprayDensity, setSprayDensity] = useState<number>(10);
  const [brushSpacing, setBrushSpacing] = useState<number>(10); 
  const [activeBrushCategory, setActiveBrushCategory] = useState<'pen' | 'pencil' | 'imported'>('pen');
  
  // Symmetry
  const [symmetryWays, setSymmetryWays] = useState<number>(1); 

  // Panel settings
  const [gutterSize, setGutterSize] = useState<number>(16);

  // Speech bubble style
  const [bubbleShape, setBubbleShape] = useState<'ellipse' | 'rect'>('ellipse');

  // Stabilizer tracking buffers
  const stabilizationBuffer = useRef<{ x: number; y: number }[]>([]);

  // Hover Brush preview circle
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);

  // Selection & Lasso
  const [hasSelection, setHasSelection] = useState(false);
  const [selectionRect, setSelectionRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [selectionPoints, setSelectionPoints] = useState<{ x: number; y: number }[]>([]);
  const [selectionStart, setSelectionStart] = useState<{ x: number; y: number } | null>(null);
  const [lassoActivePoints, setLassoActivePoints] = useState<{ x: number; y: number }[]>([]);

  // Pages
  const [pages, setPages] = useState<Page[]>([]);
  const [activePageId, setActivePageId] = useState<string>('');

  // Layers
  const [layers, setLayers] = useState<Layer[]>([]);
  const [activeLayerId, setActiveLayerId] = useState<string>('');
  const [editingLayerId, setEditingLayerId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  
  // Panels
  const [panels, setPanels] = useState<ComicPanel[]>([
    { id: 'root', x: 50, y: 50, w: 1100, h: 1100 }
  ]);

  // Speech bubbles
  const [bubbles, setBubbles] = useState<SpeechBubble[]>([]);
  const [activeBubbleId, setActiveBubbleId] = useState<string | null>(null);
  const [showRulers, setShowRulers] = useState<boolean>(true);
  const [showGrid, setShowGrid] = useState<boolean>(false);
  const [gridSize, setGridSize] = useState<number>(64);
  const [showGuides, setShowGuides] = useState<boolean>(true);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [snapToGrid, setSnapToGrid] = useState<boolean>(false);
  const [snapToGuides, setSnapToGuides] = useState<boolean>(true);

  const [draggedTailId, setDraggedTailId] = useState<string | null>(null);

  // History stack
  const [history, setHistory] = useState<string[][]>([]); 
  const [historyIndex, setHistoryIndex] = useState<number>(-1);

  // Recovery slot state

  const [shortcuts, setShortcuts] = useState<Record<string, string>>({
    brush: 'b',
    eraser: 'e',
    select: 's',
    lasso: 'l',
    fill: 'f',
    panel: 'p',
    bubble: 'g',
    eyedropper: 'i',
    transform: 't',
    swapColors: 'x',
    undo: 'z',
    redo: 'y',
    clearSelection: 'd'
  });
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [listeningAction, setListeningAction] = useState<string | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem('sloppainty_shortcuts');
    if (saved) {
      try { setShortcuts(JSON.parse(saved)); } catch (e) {}
    }
  }, []);

  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFormat, setExportFormat] = useState<'pdf' | 'png'>('pdf');
  const [exportDpi, setExportDpi] = useState<number>(300);
  const [showRecoveryModal, setShowRecoveryModal] = useState(false);
  const [recoveryData, setRecoveryData] = useState<any>(null);

  const canvasWidth = 1200;
  const canvasHeight = 1200;
  const viewportRef = useRef<HTMLDivElement>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const colorWheelCanvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawing = useRef(false);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);

  const isDraggingHue = useRef(false);
  const isDraggingSV = useRef(false);

  const standardTextures = [
    { name: 'Circle Brush', path: '' },
    { name: 'Charcoal', path: '/textures/charcoal.png' },
    { name: 'Star Particle', path: '/textures/star.png' },
    { name: 'Square', path: '/textures/square.png' },
  ];

  const importedBrushes: BrushPreset[] = importedBrushesData as BrushPreset[];

  // Setup first layer, recover palettes, and recovery slot

  useEffect(() => {
    const defaultLayer = createNewLayer('Background Paper');
    defaultLayer.ctx.fillStyle = '#ffffff';
    defaultLayer.ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    
    const lineLayer = createNewLayer('Line Art');
    defaultLayer.type = 'layer';
    defaultLayer.parentId = null;
    lineLayer.type = 'layer';
    lineLayer.parentId = null;
    const initLayers = [lineLayer, defaultLayer];
    
    const initialPageId = Math.random().toString(36).substring(7);
    const initialPage: Page = {
      id: initialPageId,
      name: 'Page 1',
      layers: initLayers,
      panels: [{ id: 'root', x: 50, y: 50, w: 1100, h: 1100 }],
      bubbles: [],
      gutterSize: 16,
      thumbnailUrl: ''
    };
    
    setPages([initialPage]);
    setActivePageId(initialPageId);
    setLayers(initLayers);
    setActiveLayerId(lineLayer.id);

    // Palettes recovery
    const savedPalettes = localStorage.getItem('sloppainty_palettes');
    if (savedPalettes) {
      try {
        setPalettes(JSON.parse(savedPalettes));
      } catch (e) {}
    }

    // Query IndexedDB for recovery
    getAutosaveFromDB((rec) => {
      if (rec && rec.timestamp) {
        const lastManualSave = localStorage.getItem('last_manual_save_timestamp');
        const lastManualTime = lastManualSave ? parseInt(lastManualSave) : 0;
        if (rec.timestamp > lastManualTime) {
          setRecoveryData(rec.data);
          setShowRecoveryModal(true);
        }
      }
    });

    // Initialize synced color states
    updateColorStates(primaryColor);
  }, []);

  // Sync color changes with HSV and RGB
  const updateColorStates = (hex: string) => {
    const rgb = hexToRgb(hex);
    setRgbR(rgb.r);
    setRgbG(rgb.g);
    setRgbB(rgb.b);

    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    setHsvH(hsv.h);
    setHsvS(hsv.s);
    setHsvV(hsv.v);
  };

  // Sync HSV inputs back to hex and RGB
  const syncFromHsv = (h: number, s: number, v: number) => {
    const rgb = hsvToRgb(h, s, v);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    setRgbR(rgb.r);
    setRgbG(rgb.g);
    setRgbB(rgb.b);
    if (activeColorSlot === 'primary') setPrimaryColor(hex);
    else setSecondaryColor(hex);
  };

  // Sync RGB inputs back to hex and HSV
  const syncFromRgb = (r: number, g: number, b: number) => {
    const hex = rgbToHex(r, g, b);
    const hsv = rgbToHsv(r, g, b);
    setHsvH(hsv.h);
    setHsvS(hsv.s);
    setHsvV(hsv.v);
    if (activeColorSlot === 'primary') setPrimaryColor(hex);
    else setSecondaryColor(hex);
  };

  // Trigger when primaryColor/secondaryColor state changes
  useEffect(() => {
    const hex = activeColorSlot === 'primary' ? primaryColor : secondaryColor;
    updateColorStates(hex);
  }, [primaryColor, secondaryColor, activeColorSlot]);

  // Redraw HSV Canvas color wheel
  useEffect(() => {
    const canvas = colorWheelCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, 180, 180);
    const cx = 90;
    const cy = 90;

    // 1. Draw Hue Ring
    for (let angle = 0; angle < 360; angle++) {
      const startAngle = (angle - 0.5) * Math.PI / 180;
      const endAngle = (angle + 1.5) * Math.PI / 180;
      ctx.beginPath();
      ctx.arc(cx, cy, 82, startAngle, endAngle);
      ctx.lineWidth = 14;
      ctx.strokeStyle = `hsl(${angle}, 100%, 50%)`;
      ctx.stroke();
    }

    // 2. Draw Saturation/Value Square
    // Top-left: HSV(H, 0, 100) (White)
    // Top-right: HSV(H, 100, 100) (Pure Hue)
    // Bottom-left: HSV(H, 0, 0) (Black)
    // Bottom-right: HSV(H, 100, 0) (Black)
    const size = 80;
    const x0 = cx - size / 2;
    const y0 = cy - size / 2;


    for (let x = 0; x < size; x++) {
      const s = (x / size) * 100;
      const grad = ctx.createLinearGradient(x0 + x, y0, x0 + x, y0 + size);
      
      // Calculate top point (V = 100)
      const rgbTop = hsvToRgb(hsvH, s, 100);
      grad.addColorStop(0, `rgb(${rgbTop.r}, ${rgbTop.g}, ${rgbTop.b})`);
      grad.addColorStop(1, '#000000');

      ctx.fillStyle = grad;
      ctx.fillRect(x0 + x, y0, 1, size);
    }

    // 3. Draw Hue cursor indicator
    const rad = (hsvH * Math.PI) / 180;
    const hx = cx + 82 * Math.cos(rad);
    const hy = cy + 82 * Math.sin(rad);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(hx, hy, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#000000';
    ctx.beginPath();
    ctx.arc(hx, hy, 6, 0, Math.PI * 2);
    ctx.stroke();

    // 4. Draw SV cursor indicator
    const svX = x0 + (hsvS / 100) * size;
    const svY = y0 + (1 - hsvV / 100) * size;
    ctx.strokeStyle = hsvV > 50 ? '#000000' : '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(svX, svY, 4, 0, Math.PI * 2);
    ctx.stroke();

  }, [hsvH, hsvS, hsvV]);

  const handleColorWheelPointer = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = colorWheelCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const cx = 90;
    const cy = 90;
    const size = 80;
    const x0 = cx - size / 2;
    const y0 = cy - size / 2;

    const dist = Math.hypot(mx - cx, my - cy);

    // If click is on the Hue ring
    if (dist >= 72 && dist <= 90) {
      isDraggingHue.current = true;
      const angle = Math.round(Math.atan2(my - cy, mx - cx) * 180 / Math.PI + 360) % 360;
      setHsvH(angle);
      syncFromHsv(angle, hsvS, hsvV);
    } 
    // If click is inside the SV box
    else if (mx >= x0 && mx <= x0 + size && my >= y0 && my <= y0 + size) {
      isDraggingSV.current = true;
      const s = Math.round(((mx - x0) / size) * 100);
      const v = Math.round((1 - (my - y0) / size) * 100);
      setHsvS(s);
      setHsvV(v);
      syncFromHsv(hsvH, s, v);
    }
  };

  const handleColorWheelMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDraggingHue.current && !isDraggingSV.current) return;
    const canvas = colorWheelCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const cx = 90;
    const cy = 90;
    const size = 80;
    const x0 = cx - size / 2;
    const y0 = cy - size / 2;

    if (isDraggingHue.current) {
      const angle = Math.round(Math.atan2(my - cy, mx - cx) * 180 / Math.PI + 360) % 360;
      setHsvH(angle);
      syncFromHsv(angle, hsvS, hsvV);
    } else if (isDraggingSV.current) {
      const s = Math.max(0, Math.min(100, Math.round(((mx - x0) / size) * 100)));
      const v = Math.max(0, Math.min(100, Math.round((1 - (my - y0) / size) * 100)));
      setHsvS(s);
      setHsvV(v);
      syncFromHsv(hsvH, s, v);
    }
  };

  // Preload texture stamp image
  useEffect(() => {
    if (!brushTexture) {
      setBrushTextureImage(null);
      return;
    }
    const img = new Image();
    img.src = brushTexture;
    img.onload = () => setBrushTextureImage(img);
  }, [brushTexture]);

  const triggerAutosave = async () => {
    if (layers.length === 0) return;
    
    // Sync active page before backup
    const syncedPages = await syncActivePageToPages();

    try {
      const statePages = await Promise.all(syncedPages.map(async p => ({
        id: p.id,
        name: p.name,
        panels: p.panels,
        bubbles: p.bubbles,
        gutterSize: p.gutterSize,
        thumbnailUrl: p.thumbnailUrl,
        layers: await Promise.all(p.layers.map(async l => {
          const blob = await new Promise<Blob | null>(res => l.canvas.toBlob(res, 'image/png'));
          return {
            id: l.id,
            name: l.name,
            visible: l.visible,
            opacity: l.opacity,
            blendMode: l.blendMode,
            isScreentone: l.isScreentone,
            screentoneDensity: l.screentoneDensity,
            screentoneAngle: l.screentoneAngle,
            blob,
            dataUrl: null // deprecate old string
          };
        }))
      })));

      const state = {
        pages: statePages,
        activePageId,
        bubbleShape,
        brushColor: primaryColor,
        secondaryColor,
        version: 2
      };
      
      storeAutosaveInDB(state);
      console.log("Sloppainty multi-page autosave (Blobs) successfully captured in IndexedDB.");
    } catch (err) {
      console.error("Autosave failed:", err);
    }
  };

  // Autosave interval hook
  useEffect(() => {
    if (layers.length === 0) return;
    const timer = setInterval(() => {
      triggerAutosave();
    }, 300000);
  

  return () => clearInterval(timer);
  }, [layers, panels, bubbles, brushSize, brushOpacity, brushHardness, primaryColor, secondaryColor, rotation]);



  // Global Keydown bindings
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'TEXTAREA') {
        return;
      }
      const lowerKey = e.key.toLowerCase();

      // Color swap
      if (lowerKey === shortcuts.swapColors) {
        e.preventDefault();
        const temp = primaryColor;
        setPrimaryColor(secondaryColor);
        setSecondaryColor(temp);
      }


      // Delete selection
      if (lowerKey === 'delete' || lowerKey === 'backspace') {
        if (hasSelection && !transformState.isActive) {
          const active = layers.find(l => l.id === activeLayerId);
          if (active && !active.locked && active.type !== 'group') {
            e.preventDefault();
            const backup = document.createElement('canvas');
            backup.width = canvasWidth; backup.height = canvasHeight;
            backup.getContext('2d')!.drawImage(active.canvas, 0, 0);

            const maskCanvas = document.createElement('canvas');
            maskCanvas.width = canvasWidth; maskCanvas.height = canvasHeight;
            const maskCtx = maskCanvas.getContext('2d')!;
            
            maskCtx.fillStyle = 'black';
            if (selectionPoints.length > 0) {
              maskCtx.beginPath();
              maskCtx.moveTo(selectionPoints[0].x, selectionPoints[0].y);
              selectionPoints.forEach(p => maskCtx.lineTo(p.x, p.y));
              maskCtx.closePath();
              maskCtx.fill();
            } else if (selectionRect) {
              maskCtx.fillRect(selectionRect.x, selectionRect.y, selectionRect.w, selectionRect.h);
            }

            active.ctx.save();
            active.ctx.globalCompositeOperation = 'destination-out';
            active.ctx.drawImage(maskCanvas, 0, 0);
            active.ctx.restore();

            saveHistory();
            compositeCanvas();
          }
        }
      }

      // Undo / Redo
      if ((e.ctrlKey || e.metaKey) && lowerKey === shortcuts.undo) {
        e.preventDefault();
        if (e.shiftKey) triggerRedo();
        else triggerUndo();
      } else if ((e.ctrlKey || e.metaKey) && lowerKey === shortcuts.redo) {
        e.preventDefault();
        triggerRedo();
      }
      
      // Selection clear
      if ((e.ctrlKey || e.metaKey) && lowerKey === shortcuts.clearSelection) {
        e.preventDefault();
        setHasSelection(false);
        setSelectionRect(null);
        setSelectionPoints([]);
      }

      // Tools
      if (lowerKey === shortcuts.brush) handleToolSelect('brush');
      if (lowerKey === shortcuts.eraser) handleToolSelect('eraser');
      if (lowerKey === shortcuts.select) handleToolSelect('select');
      if (lowerKey === shortcuts.lasso) handleToolSelect('lasso');
      if (lowerKey === shortcuts.fill) handleToolSelect('fill');
      if (lowerKey === shortcuts.panel) handleToolSelect('panel');
      if (lowerKey === shortcuts.bubble) handleToolSelect('bubble');
      if (lowerKey === shortcuts.eyedropper) handleToolSelect('eyedropper');
      if (lowerKey === shortcuts.transform) handleToolSelect('transform');

      if (e.key === '[') setBrushSize(prev => Math.max(1, prev - 5));
      if (e.key === ']') setBrushSize(prev => Math.min(200, prev + 5));
    };

    window.addEventListener('keydown', handleKeyDown);
  

  return () => window.removeEventListener('keydown', handleKeyDown);
  }, [historyIndex, history, layers, activeLayerId, primaryColor, secondaryColor, shortcuts]);

  // Apply Selection clipping path using predicting EvenOdd winding
  const applySelectionClip = (ctx: CanvasRenderingContext2D) => {
    if (!hasSelection) return;
    ctx.beginPath();
    if (selectionPoints.length > 0) {
      ctx.moveTo(selectionPoints[0].x, selectionPoints[0].y);
      selectionPoints.forEach(p => ctx.lineTo(p.x, p.y));
      ctx.closePath();
    } else if (selectionRect) {
      ctx.rect(selectionRect.x, selectionRect.y, selectionRect.w, selectionRect.h);
    }
    ctx.clip('evenodd');
  };

  // Composition: Draws layers stack, panels, selection, bubbles onto viewport canvas
  const compositeCanvas = () => {
    const mainCanvas = mainCanvasRef.current;
    if (!mainCanvas) return;
    const ctx = mainCanvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    // Checkerboard Background
    const checkSize = 16;
    for (let x = 0; x < canvasWidth; x += checkSize * 2) {
      for (let y = 0; y < canvasHeight; y += checkSize * 2) {
        ctx.fillStyle = '#f0f0f0';
        ctx.fillRect(x, y, checkSize, checkSize);
        ctx.fillRect(x + checkSize, y + checkSize, checkSize, checkSize);
        ctx.fillStyle = '#e2e2e5';
        ctx.fillRect(x + checkSize, y, checkSize, checkSize);
        ctx.fillRect(x, y + checkSize, checkSize, checkSize);
      }
    }

    // Build roots and composite recursively
    const roots = layers.filter(l => l.parentId === null);
    
    const getLayerPixels = (layer: Layer): HTMLCanvasElement => {
      let basePixelsCanvas = layer.canvas;
      
      if (layer.type === 'group') {
        layer.ctx.clearRect(0, 0, canvasWidth, canvasHeight);
        const children = layers.filter(l => l.parentId === layer.id);
        compositeTree(children, layer.ctx);
        basePixelsCanvas = layer.canvas;
      }
      
      // Inject Transform preview
      if (transformState.isActive && transformState.sourceLayerId === layer.id && transformState.transformPixels) {
        const previewCanvas = document.createElement('canvas');
        previewCanvas.width = canvasWidth; previewCanvas.height = canvasHeight;
        const previewCtx = previewCanvas.getContext('2d')!;
        
        // Draw the layer's current state (which has the target pixels erased)
        previewCtx.drawImage(basePixelsCanvas, 0, 0);
        
        // Draw the transformed pixels
        previewCtx.save();
        previewCtx.translate(transformState.x, transformState.y);
        previewCtx.rotate(transformState.rotation);
        previewCtx.scale(transformState.scaleX * (transformState.flipH ? -1 : 1), transformState.scaleY * (transformState.flipV ? -1 : 1));
        previewCtx.translate(-transformState.x, -transformState.y);
        previewCtx.drawImage(transformState.transformPixels, 0, 0);
        previewCtx.restore();
        
        basePixelsCanvas = previewCanvas;
      }
      
      if (layer.isScreentone) {
        const maskCanvas = document.createElement('canvas');
        maskCanvas.width = canvasWidth;
        maskCanvas.height = canvasHeight;
        const maskCtx = maskCanvas.getContext('2d')!;
        
        const toneCanvas = document.createElement('canvas');
        toneCanvas.width = canvasWidth;
        toneCanvas.height = canvasHeight;
        const toneCtx = toneCanvas.getContext('2d')!;
        
        const d = Math.max(4, 100 - layer.screentoneDensity);
        const patCanvas = document.createElement('canvas');
        patCanvas.width = d;
        patCanvas.height = d;
        const patCtx = patCanvas.getContext('2d')!;
        patCtx.fillStyle = '#ffffff';
        patCtx.fillRect(0, 0, d, d);
        
        patCtx.fillStyle = '#000000';
        patCtx.beginPath();
        patCtx.arc(d/2, d/2, d/4, 0, Math.PI * 2);
        patCtx.fill();

        toneCtx.save();
        toneCtx.translate(canvasWidth/2, canvasHeight/2);
        toneCtx.rotate((layer.screentoneAngle * Math.PI) / 180);
        toneCtx.translate(-canvasWidth/2, -canvasHeight/2);
        
        const pattern = toneCtx.createPattern(patCanvas, 'repeat')!;
        toneCtx.fillStyle = pattern;
        toneCtx.fillRect(0, 0, canvasWidth, canvasHeight);
        toneCtx.restore();

        maskCtx.drawImage(basePixelsCanvas, 0, 0);
        maskCtx.globalCompositeOperation = 'source-in';
        maskCtx.drawImage(toneCanvas, 0, 0);
        
        return maskCanvas;
      }
      
      return basePixelsCanvas;
    };

    const compositeTree = (nodes: Layer[], targetCtx: CanvasRenderingContext2D) => {
      const reversed = nodes.slice().reverse();
      
      for (let i = 0; i < reversed.length; i++) {
        const baseLayer = reversed[i];
        if (baseLayer.clipped) continue; // Clipped layers without a base are ignored (standard behavior)
        if (!baseLayer.visible) {
          // If base layer is invisible, skip it AND skip its clipped children
          let j = i + 1;
          while (j < reversed.length && reversed[j].clipped) j++;
          i = j - 1;
          continue;
        }

        // 1. Draw base layer
        const basePixels = getLayerPixels(baseLayer);
        targetCtx.save();
        targetCtx.globalAlpha = baseLayer.opacity;
        targetCtx.globalCompositeOperation = baseLayer.blendMode;
        targetCtx.drawImage(basePixels, 0, 0);
        targetCtx.restore();

        // 2. Draw clipped children
        let j = i + 1;
        while (j < reversed.length && reversed[j].clipped) {
          const clippedLayer = reversed[j];
          if (clippedLayer.visible) {
            const clippedPixels = getLayerPixels(clippedLayer);
            
            // Mask the clipped pixels
            const maskedCanvas = document.createElement('canvas');
            maskedCanvas.width = canvasWidth;
            maskedCanvas.height = canvasHeight;
            const maskedCtx = maskedCanvas.getContext('2d')!;
            
            // Draw clipped content
            maskedCtx.drawImage(clippedPixels, 0, 0);
            
            // Apply base layer alpha as mask, inheriting base layer's opacity
            maskedCtx.globalCompositeOperation = 'destination-in';
            maskedCtx.globalAlpha = baseLayer.opacity;
            maskedCtx.drawImage(basePixels, 0, 0);
            
            // Draw to target using clipped layer's blend mode and opacity
            targetCtx.save();
            targetCtx.globalAlpha = clippedLayer.opacity;
            targetCtx.globalCompositeOperation = clippedLayer.blendMode;
            targetCtx.drawImage(maskedCanvas, 0, 0);
            targetCtx.restore();
          }
          j++;
        }
        i = j - 1; // skip processed clipped children
      }
    };
    
    compositeTree(roots, ctx);

    // Draw Panels
    ctx.save();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 6;
    panels.forEach(p => {
      ctx.strokeRect(p.x, p.y, p.w, p.h);
    });
    ctx.restore();

    // Draw Speech bubbles
    ctx.save();
    bubbles.forEach(b => {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 4;
      
      ctx.beginPath();
      if (b.shape === 'rect') {
        ctx.rect(b.x - b.w/2, b.y - b.h/2, b.w, b.h);
      } else {
        ctx.ellipse(b.x, b.y, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      const angle = Math.atan2(b.tailY - b.y, b.tailX - b.x);
      const bx1 = b.x + (b.w/2 - 10) * Math.cos(angle - 0.25);
      const by1 = b.y + (b.h/2 - 10) * Math.sin(angle - 0.25);
      const bx2 = b.x + (b.w/2 - 10) * Math.cos(angle + 0.25);
      const by2 = b.y + (b.h/2 - 10) * Math.sin(angle + 0.25);
      
      ctx.moveTo(bx1, by1);
      ctx.lineTo(b.tailX, b.tailY);
      ctx.lineTo(bx2, by2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      if (b.shape === 'rect') {
        ctx.rect(b.x - b.w/2, b.y - b.h/2, b.w, b.h);
      } else {
        ctx.ellipse(b.x, b.y, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#000000';
      ctx.font = `600 ${b.fontSize || 18}px Outfit, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.text, b.x, b.y);

      if (activeTool === 'bubble') {
        ctx.fillStyle = '#6c5ce7';
        ctx.beginPath();
        ctx.arc(b.tailX, b.tailY, 8, 0, Math.PI * 2);
        ctx.fill();
      }
    });
    ctx.restore();

    // Draw Selection outline
    if (hasSelection) {
      ctx.save();
      ctx.strokeStyle = '#6c5ce7';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      if (selectionPoints.length > 0) {
        ctx.beginPath();
        ctx.moveTo(selectionPoints[0].x, selectionPoints[0].y);
        selectionPoints.forEach(p => ctx.lineTo(p.x, p.y));
        ctx.closePath();
        ctx.stroke();
      } else if (selectionRect) {
        ctx.strokeRect(selectionRect.x, selectionRect.y, selectionRect.w, selectionRect.h);
      }
      ctx.restore();
    }

    // Draw active lasso draw line
    if (activeTool === 'lasso' && lassoActivePoints.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#6c5ce7';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(lassoActivePoints[0].x, lassoActivePoints[0].y);
      lassoActivePoints.forEach(p => ctx.lineTo(p.x, p.y));
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
    // Draw Grid
    if (showGrid && gridSize > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(108, 92, 231, 0.15)'; // faint purple grid
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= canvasWidth; x += gridSize) {
        ctx.moveTo(x, 0); ctx.lineTo(x, canvasHeight);
      }
      for (let y = 0; y <= canvasHeight; y += gridSize) {
        ctx.moveTo(0, y); ctx.lineTo(canvasWidth, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Draw Guides
    if (showGuides) {
      ctx.save();
      ctx.strokeStyle = '#00f0ff'; // Cyan guides
      ctx.lineWidth = 1 / scale; // Keep them visually 1px regardless of scale if possible, but actually we are inside canvas scaling? Wait, ctx is not scaled here! So just 1px
      ctx.beginPath();
      guides.forEach(g => {
        if (g.axis === 'x') {
          ctx.moveTo(g.pos, 0); ctx.lineTo(g.pos, canvasHeight);
        } else {
          ctx.moveTo(0, g.pos); ctx.lineTo(canvasWidth, g.pos);
        }
      });
      ctx.stroke();
      ctx.restore();
    }

    // Draw Transform Tool UI
    if (transformState.isActive) {
      ctx.save();
      ctx.translate(transformState.x, transformState.y);
      ctx.rotate(transformState.rotation);
      
      const w = transformState.width * transformState.scaleX * (transformState.flipH ? -1 : 1);
      const h = transformState.height * transformState.scaleY * (transformState.flipV ? -1 : 1);
      
      // Draw bounding box
      ctx.strokeStyle = '#ff4757';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-w/2, -h/2, w, h);
      
      // Draw handles
      ctx.fillStyle = '#ffffff';
      const hw = w/2; const hh = h/2;
      const hs = 4; // handle size half
      const handles = [
        [-hw, -hh], [0, -hh], [hw, -hh],
        [-hw, 0],             [hw, 0],
        [-hw, hh],  [0, hh],  [hw, hh]
      ];
      handles.forEach(p => {
        ctx.fillRect(p[0] - hs, p[1] - hs, hs*2, hs*2);
        ctx.strokeRect(p[0] - hs, p[1] - hs, hs*2, hs*2);
      });
      
      // Rotate handle
      ctx.beginPath();
      ctx.moveTo(0, -hh);
      ctx.lineTo(0, -hh - 24);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -hh - 24, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      
      ctx.restore();
    }
  };

  useEffect(() => {
    compositeCanvas();
  }, [layers, panels, bubbles, gutterSize, activePageId, hasSelection, selectionRect, selectionPoints, transformState, showGrid, gridSize, showGuides, guides]);

  const generateThumbnail = async (): Promise<string> => {
    const mainCanvas = mainCanvasRef.current;
    if (!mainCanvas) return '';
    const tc = document.createElement('canvas');
    tc.width = 128;
    tc.height = 128;
    const tctx = tc.getContext('2d')!;
    tctx.drawImage(mainCanvas, 0, 0, 128, 128);
    return tc.toDataURL('image/png');
  };

  const syncActivePageToPages = async (): Promise<Page[]> => {
    if (!activePageId) return pages;
    const thumb = await generateThumbnail();
    return pages.map(p => p.id === activePageId ? {
      ...p,
      layers,
      panels,
      bubbles,
      gutterSize,
      thumbnailUrl: thumb
    } : p);
  };

  const switchPage = async (pageId: string) => {
    if (pageId === activePageId) return;
    const updatedPages = await syncActivePageToPages();
    setPages(updatedPages);
    setActivePageId(pageId);
    
    const targetPage = updatedPages.find(p => p.id === pageId);
    if (targetPage) {
      setLayers(targetPage.layers);
      if (targetPage.layers.length > 0) setActiveLayerId(targetPage.layers[0].id);
      else setActiveLayerId('');
      setPanels(targetPage.panels);
      setBubbles(targetPage.bubbles);
      setGutterSize(targetPage.gutterSize);
      setHistory([]);
      setHistoryIndex(-1);
    }
  };

  const addNewPage = async () => {
    const updatedPages = await syncActivePageToPages();
    const newPageId = Math.random().toString(36).substring(7);
    
    const defaultLayer = createNewLayer('Background Paper');
    defaultLayer.ctx.fillStyle = '#ffffff';
    defaultLayer.ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    const lineLayer = createNewLayer('Line Art');
    defaultLayer.type = 'layer';
    defaultLayer.parentId = null;
    lineLayer.type = 'layer';
    lineLayer.parentId = null;
    const initialLayers = [lineLayer, defaultLayer];
    
    const newPage: Page = {
      id: newPageId,
      name: `Page ${updatedPages.length + 1}`,
      layers: initialLayers,
      panels: [{ id: 'root', x: 50, y: 50, w: 1100, h: 1100 }],
      bubbles: [],
      gutterSize: 16,
      thumbnailUrl: ''
    };
    
    setPages([...updatedPages, newPage]);
    setActivePageId(newPageId);
    setLayers(newPage.layers);
    setActiveLayerId(lineLayer.id);
    setPanels(newPage.panels);
    setBubbles(newPage.bubbles);
    setGutterSize(newPage.gutterSize);
    setHistory([]);
    setHistoryIndex(-1);
  };

  const deletePage = async (pageId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (pages.length <= 1) {
      alert("Cannot delete the last remaining page.");
      return;
    }
    if (!confirm("Are you sure you want to delete this page?")) return;
    
    const updatedPages = (await syncActivePageToPages()).filter(p => p.id !== pageId);
    setPages(updatedPages);
    
    if (activePageId === pageId) {
      const targetPage = updatedPages[0];
      setActivePageId(targetPage.id);
      setLayers(targetPage.layers);
      if (targetPage.layers.length > 0) setActiveLayerId(targetPage.layers[0].id);
      else setActiveLayerId('');
      setPanels(targetPage.panels);
      setBubbles(targetPage.bubbles);
      setGutterSize(targetPage.gutterSize);
      setHistory([]);
      setHistoryIndex(-1);
    }
  };


  const createNewGroup = (name: string): Layer => {
    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext('2d')!;
    return {
      id: Math.random().toString(36).substring(7),
      name,
      type: 'group',
      parentId: null,
      expanded: true,
      clipped: false,
      locked: false,
      visible: true,
      opacity: 1.0,
      blendMode: 'source-over',
      isScreentone: false,
      screentoneDensity: 40,
      screentoneAngle: 45,
      canvas,
      ctx
    };
  };

  const createNewLayer = (name: string, parentId: string | null = null): Layer => {
    const canv = document.createElement('canvas');
    canv.width = canvasWidth;
    canv.height = canvasHeight;
    const ctx = canv.getContext('2d')!;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    return {
      id: Math.random().toString(36).substring(7),
      name,
      type: 'layer',
      parentId,
      clipped: false,
      locked: false,
      visible: true,
      opacity: 1.0,
      blendMode: 'source-over',
      isScreentone: false,
      screentoneDensity: 40,
      screentoneAngle: 45,
      canvas: canv,
      ctx
    };
  };


  // --- TRANSFORM TOOL METHODS ---
  const startTransform = () => {
    if (transformState.isActive) return;
    const active = layers.find(l => l.id === activeLayerId);
    if (!active || active.type === 'group') {
      alert("Please select a raster layer to transform.");
      return;
    }
    if (active.locked) {
      alert("Cannot transform a locked layer.");
      return;
    }


    const backupCanvas = document.createElement('canvas');
    backupCanvas.width = canvasWidth; backupCanvas.height = canvasHeight;
    backupCanvas.getContext('2d')!.drawImage(active.canvas, 0, 0);

    const targetCanvas = document.createElement('canvas');
    targetCanvas.width = canvasWidth; targetCanvas.height = canvasHeight;
    const targetCtx = targetCanvas.getContext('2d')!;

    // Create selection mask
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = canvasWidth; maskCanvas.height = canvasHeight;
    const maskCtx = maskCanvas.getContext('2d')!;
    if (hasSelection) {
      maskCtx.fillStyle = 'black';
      if (selectionPoints.length > 0) {
        maskCtx.beginPath();
        maskCtx.moveTo(selectionPoints[0].x, selectionPoints[0].y);
        selectionPoints.forEach(p => maskCtx.lineTo(p.x, p.y));
        maskCtx.closePath();
        maskCtx.fill();
      } else if (selectionRect) {
        maskCtx.fillRect(selectionRect.x, selectionRect.y, selectionRect.w, selectionRect.h);
      }
    } else {
      maskCtx.fillStyle = 'black';
      maskCtx.fillRect(0, 0, canvasWidth, canvasHeight);
    }

    // Copy selected pixels from active layer to targetCanvas
    targetCtx.drawImage(active.canvas, 0, 0);
    targetCtx.globalCompositeOperation = 'destination-in';
    targetCtx.drawImage(maskCanvas, 0, 0);

    // Erase selected pixels from active layer
    active.ctx.save();
    active.ctx.globalCompositeOperation = 'destination-out';
    active.ctx.drawImage(maskCanvas, 0, 0);
    active.ctx.restore();

    // Determine bounding box (approximate as full canvas for now to keep it simple, or based on selection rect if rect)
    let minX = 0, minY = 0, maxX = canvasWidth, maxY = canvasHeight;
    if (hasSelection && selectionRect && selectionPoints.length === 0) {
      minX = selectionRect.x; minY = selectionRect.y; maxX = selectionRect.x + selectionRect.w; maxY = selectionRect.y + selectionRect.h;
    }

    setTransformState({
      isActive: true,
      sourceLayerId: activeLayerId,
      transformPixels: targetCanvas,
      originalLayerBackup: backupCanvas,
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      width: maxX - minX,
      height: maxY - minY,
      scaleX: 1, scaleY: 1, rotation: 0, flipH: false, flipV: false, activeHandle: null
    });
  };

  const commitTransform = () => {
    if (!transformState.isActive || !transformState.sourceLayerId || !transformState.transformPixels) return;
    
    const active = layers.find(l => l.id === transformState.sourceLayerId);
    if (active && active.type !== 'group') {
      active.ctx.save();
      active.ctx.translate(transformState.x, transformState.y);
      active.ctx.rotate(transformState.rotation);
      active.ctx.scale(transformState.scaleX * (transformState.flipH ? -1 : 1), transformState.scaleY * (transformState.flipV ? -1 : 1));
      active.ctx.translate(-transformState.x, -transformState.y);
      active.ctx.drawImage(transformState.transformPixels, 0, 0);
      active.ctx.restore();
      saveHistory();
    }
    
    setTransformState({ ...transformState, isActive: false, transformPixels: null, originalLayerBackup: null });
    setActiveTool('brush');
  };

  const cancelTransform = () => {
    if (!transformState.isActive || !transformState.sourceLayerId || !transformState.originalLayerBackup) return;
    const active = layers.find(l => l.id === transformState.sourceLayerId);
    if (active && active.type !== 'group') {
      active.ctx.clearRect(0, 0, canvasWidth, canvasHeight);
      active.ctx.drawImage(transformState.originalLayerBackup, 0, 0);
    }
    setTransformState({ ...transformState, isActive: false, transformPixels: null, originalLayerBackup: null });
    setActiveTool('brush');
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (activeTool === 'transform' && transformState.isActive) {
        if (e.key === 'Enter') commitTransform();
        if (e.key === 'Escape') cancelTransform();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
  

  return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTool, transformState, commitTransform, cancelTransform]);

  const handleToolSelect = (tool: string) => {
    if (transformState.isActive && tool !== 'transform') {
      commitTransform();
    }
    if (tool === 'transform' && !transformState.isActive) {
      startTransform();
    }
    setActiveTool(tool as any);
  };



  const topRulerRef = useRef<HTMLCanvasElement>(null);
  const leftRulerRef = useRef<HTMLCanvasElement>(null);

  const drawRulers = () => {
    if (!showRulers || !viewportRef.current || !topRulerRef.current || !leftRulerRef.current) return;
    
    const rect = viewportRef.current.getBoundingClientRect();
    const tw = topRulerRef.current;
    const lw = leftRulerRef.current;
    
    // Set actual canvas size to match DOM size
    if (tw.width !== rect.width) tw.width = rect.width;
    if (lw.height !== rect.height) lw.height = rect.height;
    
    const tctx = tw.getContext('2d')!;
    const lctx = lw.getContext('2d')!;
    
    tctx.clearRect(0, 0, tw.width, 20);
    lctx.clearRect(0, 0, 20, lw.height);
    
    tctx.fillStyle = '#1e1e24';
    tctx.fillRect(0, 0, tw.width, 20);
    lctx.fillStyle = '#1e1e24';
    lctx.fillRect(0, 0, 20, lw.height);
    
    tctx.fillStyle = '#8c8c9a';
    lctx.fillStyle = '#8c8c9a';
    tctx.font = '10px sans-serif';
    lctx.font = '10px sans-serif';
    tctx.textBaseline = 'top';
    lctx.textAlign = 'right';
    
    // Draw top ruler ticks
    for (let x = 0; x < tw.width; x += 50) {
      tctx.fillRect(x, 15, 1, 5);
      const mapped = getCanvasCoords(rect.left + x, rect.top);
      tctx.fillText(Math.round(mapped.x).toString(), x + 2, 2);
    }
    
    // Draw left ruler ticks
    for (let y = 0; y < lw.height; y += 50) {
      lctx.fillRect(15, y, 5, 1);
      const mapped = getCanvasCoords(rect.left, rect.top + y);
      lctx.save();
      lctx.translate(12, y + 2);
      lctx.rotate(-Math.PI / 2);
      lctx.fillText(Math.round(mapped.y).toString(), 0, 0);
      lctx.restore();
    }
  };

  useEffect(() => {
    drawRulers();
  }, [panX, panY, scale, rotation, showRulers]);

  // Guide Dragging State
  const [isDraggingGuide, setIsDraggingGuide] = useState<'x' | 'y' | null>(null);

  const handleRulerPointerDown = (axis: 'x' | 'y') => {
    setIsDraggingGuide(axis);
    setShowGuides(true);
  };

  // --- IMAGE IMPORT ---
  const imageInputRef = useRef<HTMLInputElement>(null);

  const handleImportImage = (file: File) => {
    if (!file.type.startsWith('image/')) {
      alert('Please select a valid image file.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const active = layers.find(l => l.id === activeLayerId);
        const parentId = active ? (active.type === 'group' ? active.id : active.parentId) : null;
        
        const newLayer = createNewLayer(`Imported Image`, parentId);
        
        // Scale to fit canvas if larger
        let drawW = img.width;
        let drawH = img.height;
        if (drawW > canvasWidth || drawH > canvasHeight) {
          const ratio = Math.min(canvasWidth / drawW, canvasHeight / drawH);
          drawW *= ratio;
          drawH *= ratio;
        }

        const dx = (canvasWidth - drawW) / 2;
        const dy = (canvasHeight - drawH) / 2;
        
        newLayer.ctx.drawImage(img, dx, dy, drawW, drawH);
        
        setLayers([newLayer, ...layers]);
        setActiveLayerId(newLayer.id);
        saveHistory();
      };
      img.src = e.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.name.endsWith('.slop')) {
        // Handled by handleOpenProjectFile? We don't have direct drop to open .slop yet, but let's allow it
        // We'd need to extract it to a method. For now, focus on image.
      } else if (file.type.startsWith('image/')) {
        handleImportImage(file);
      }
    }
  };

  // --- TREE HELPERS ---
  const getChildrenIds = (parentId: string): string[] => {
    return layers.filter(l => l.parentId === parentId).map(l => l.id);
  };
  const getAllDescendantIds = (parentId: string): string[] => {
    let ids = getChildrenIds(parentId);
    let allIds = [...ids];
    ids.forEach(id => { allIds = [...allIds, ...getAllDescendantIds(id)]; });
    return allIds;
  };
  
  const moveLayerFixed = (id: string, up: boolean) => {
    const layerIdx = layers.findIndex(l => l.id === id);
    if (layerIdx === -1) return;
    const layer = layers[layerIdx];
    const siblings = layers.filter(l => l.parentId === layer.parentId);
    const sibIdx = siblings.findIndex(l => l.id === id);
    
    if (up && sibIdx > 0) {
      const prevSib = siblings[sibIdx - 1];
      const prevSibIdx = layers.findIndex(l => l.id === prevSib.id);
      
      const layerAndDesc = [layer.id, ...getAllDescendantIds(layer.id)];
      const prevAndDesc = [prevSib.id, ...getAllDescendantIds(prevSib.id)];
      
      const newLayers = [...layers];
      const block1 = newLayers.filter(l => layerAndDesc.includes(l.id));
      const block2 = newLayers.filter(l => prevAndDesc.includes(l.id));
      const filtered = newLayers.filter(l => !layerAndDesc.includes(l.id) && !prevAndDesc.includes(l.id));
      
      filtered.splice(prevSibIdx, 0, ...block1, ...block2);
      setLayers(filtered);
    } else if (!up && sibIdx < siblings.length - 1) {
      const nextSib = siblings[sibIdx + 1];
      
      const layerAndDesc = [layer.id, ...getAllDescendantIds(layer.id)];
      const nextAndDesc = [nextSib.id, ...getAllDescendantIds(nextSib.id)];
      
      const newLayers = [...layers];
      const block1 = newLayers.filter(l => layerAndDesc.includes(l.id));
      const block2 = newLayers.filter(l => nextAndDesc.includes(l.id));
      const filtered = newLayers.filter(l => !layerAndDesc.includes(l.id) && !nextAndDesc.includes(l.id));
      
      const insertIdx = layers.findIndex(l => l.id === layer.id);
      filtered.splice(insertIdx, 0, ...block2, ...block1);
      setLayers(filtered);
    }
  };

  const indentLayer = (id: string) => {
    const layerIdx = layers.findIndex(l => l.id === id);
    if (layerIdx === -1) return;
    const layer = layers[layerIdx];
    const siblings = layers.filter(l => l.parentId === layer.parentId);
    const sibIdx = siblings.findIndex(l => l.id === id);
    if (sibIdx > 0) {
      const prevSib = siblings[sibIdx - 1];
      if (prevSib.type === 'group') {
        setLayers(layers.map(l => l.id === id ? { ...l, parentId: prevSib.id } : l));
      }
    }
  };

  const outdentLayer = (id: string) => {
    const layerIdx = layers.findIndex(l => l.id === id);
    if (layerIdx === -1) return;
    const layer = layers[layerIdx];
    if (layer.parentId) {
      const parent = layers.find(l => l.id === layer.parentId);
      if (parent) {
        setLayers(layers.map(l => l.id === id ? { ...l, parentId: parent.parentId } : l));
      }
    }
  };
  const deleteLayerFixed = (id: string) => {
    const toDelete = [id, ...getAllDescendantIds(id)];
    const remaining = layers.filter(l => !toDelete.includes(l.id));
    if (remaining.length === 0) return;
    setLayers(remaining);
    if (toDelete.includes(activeLayerId)) setActiveLayerId(remaining[0].id);
  };

  const addLayer = () => {
    const active = layers.find(l => l.id === activeLayerId);
    const parentId = active ? (active.type === 'group' ? active.id : active.parentId) : null;
    const l = createNewLayer(`Layer ${layers.length + 1}`, parentId);
    setLayers([l, ...layers]);
    setActiveLayerId(l.id);
    saveHistory();
  };

  const toggleScreentone = (id: string) => {
    setLayers(layers.map(l => l.id === id ? { ...l, isScreentone: !l.isScreentone } : l));
  };

  const startRenameLayer = (id: string, name: string) => {
    setEditingLayerId(id);
    setRenameValue(name);
  };

  const saveRenameLayer = (id: string) => {
    setLayers(layers.map(l => l.id === id ? { ...l, name: renameValue } : l));
    setEditingLayerId(null);
  };

  // History tracking
  const saveHistory = () => {
    const currentStates = layers.map(l => l.canvas.toDataURL());
    const nextHistory = history.slice(0, historyIndex + 1);
    setHistory([...nextHistory, currentStates]);
    setHistoryIndex(nextHistory.length);
  };

  const triggerUndo = () => {
    if (historyIndex > 0) {
      const prevIdx = historyIndex - 1;
      setHistoryIndex(prevIdx);
      restoreLayersFromDataURLs(history[prevIdx]);
    }
  };

  const triggerRedo = () => {
    if (historyIndex < history.length - 1) {
      const nextIdx = historyIndex + 1;
      setHistoryIndex(nextIdx);
      restoreLayersFromDataURLs(history[nextIdx]);
    }
  };

  const restoreLayersFromDataURLs = (dataUrls: string[]) => {
    const updated = layers.map((layer, idx) => {
      const url = dataUrls[idx];
      if (!url) return layer;
      const img = new Image();
      img.src = url;
      img.onload = () => {
        layer.ctx.clearRect(0, 0, canvasWidth, canvasHeight);
        layer.ctx.drawImage(img, 0, 0);
        compositeCanvas();
      };
      return layer;
    });
    setLayers(updated);
  };

  // Symmetrical painting helper
  const drawSymmetricalStamps = (ctx: CanvasRenderingContext2D, p1: { x: number; y: number }, p2: { x: number; y: number }, size: number, opacity: number, hardness: number, pressure: number) => {
    ctx.save();
    // Lasso Selection clipping boundary applied OUTSIDE the rotation transforms so coordinates map correctly
    applySelectionClip(ctx);

    if (symmetryWays <= 1) {
      drawStampLineNoClip(ctx, p1, p2, size, opacity, hardness, pressure);
      ctx.restore();
      return;
    }

    const cx = canvasWidth / 2;
    const cy = canvasHeight / 2;

    for (let i = 0; i < symmetryWays; i++) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((i * 360 / symmetryWays * Math.PI) / 180);
      ctx.translate(-cx, -cy);

      const rp1 = { x: p1.x, y: p1.y };
      const rp2 = { x: p2.x, y: p2.y };
      drawStampLineNoClip(ctx, rp1, rp2, size, opacity, hardness, pressure);
      
      ctx.restore();
    }
    ctx.restore();
  };

  // Drawing stamp strokes
  const drawStampLineNoClip = (ctx: CanvasRenderingContext2D, p1: { x: number; y: number }, p2: { x: number; y: number }, size: number, opacity: number, hardness: number, pressure: number) => {
    const currentMode = activeTool === 'eraser' ? 'destination-out' : brushBlendMode;
    ctx.globalCompositeOperation = currentMode;
    const finalSize = Math.max(1, size * Math.pow(pressure, brushExponent));
    const finalOpacity = opacity * Math.pow(pressure, brushExponent);

    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const spacingStep = Math.max(1, (finalSize * (brushSpacing / 100)));
    const steps = Math.ceil(dist / spacingStep);

    for (let i = 0; i <= steps; i++) {
      const t = steps === 0 ? 0 : i / steps;
      const cx = p1.x + (p2.x - p1.x) * t;
      const cy = p1.y + (p2.y - p1.y) * t;

      if (isSprayMode && activeTool !== 'eraser') {
        ctx.globalAlpha = finalOpacity;
        for (let s = 0; s < sprayDensity; s++) {
          const angle = Math.random() * Math.PI * 2;
          const r = Math.random() * (finalSize / 2);
          const sx = cx + r * Math.cos(angle);
          const sy = cy + r * Math.sin(angle);
          const dotSize = Math.max(2, finalSize / 10);
          
          if (brushTextureImage) {
            ctx.drawImage(brushTextureImage, sx - dotSize/2, sy - dotSize/2, dotSize, dotSize);
          } else {
            ctx.fillStyle = primaryColor;
            ctx.beginPath();
            ctx.arc(sx, sy, dotSize/2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else if (brushTextureImage && activeTool !== 'eraser') {
        ctx.globalAlpha = finalOpacity;
        ctx.drawImage(
          brushTextureImage, 
          cx - finalSize / 2, 
          cy - finalSize / 2, 
          finalSize, 
          finalSize
        );
      } else {
        const radGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, finalSize / 2);
        const col = hexToRgb(activeTool === 'eraser' ? '#000000' : primaryColor);
        radGrad.addColorStop(0, `rgba(${col.r}, ${col.g}, ${col.b}, ${finalOpacity})`);
        radGrad.addColorStop(1 - hardness, `rgba(${col.r}, ${col.g}, ${col.b}, ${finalOpacity * 0.5})`);
        radGrad.addColorStop(1, `rgba(${col.r}, ${col.g}, ${col.b}, 0)`);
        
        ctx.fillStyle = radGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, finalSize / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  };

  // Bucket Fill (Flood Fill) Tool
  const triggerFloodFill = (startX: number, startY: number) => {
    if (startX < 0 || startX >= canvasWidth || startY < 0 || startY >= canvasHeight) return;

    const activeLayer = layers.find(l => l.id === activeLayerId);
    if (!activeLayer) return;

    const ctx = activeLayer.ctx;
    const imgData = ctx.getImageData(0, 0, canvasWidth, canvasHeight);
    const data = imgData.data;

    const targetIdx = (Math.round(startY) * canvasWidth + Math.round(startX)) * 4;
    const targetR = data[targetIdx];
    const targetG = data[targetIdx + 1];
    const targetB = data[targetIdx + 2];
    const targetA = data[targetIdx + 3];

    const fillColor = hexToRgb(primaryColor);
    const fillR = fillColor.r;
    const fillG = fillColor.g;
    const fillB = fillColor.b;
    const fillA = Math.round(brushOpacity * 255);

    if (targetR === fillR && targetG === fillG && targetB === fillB && targetA === fillA) return;

    const queue: [number, number][] = [[Math.round(startX), Math.round(startY)]];
    const visited = new Uint8Array(canvasWidth * canvasHeight);

    while (queue.length > 0) {
      const [cx, cy] = queue.shift()!;
      const idx = (cy * canvasWidth + cx) * 4;

      if (visited[cy * canvasWidth + cx]) continue;
      visited[cy * canvasWidth + cx] = 1;

      const diff = Math.abs(data[idx] - targetR) + Math.abs(data[idx + 1] - targetG) + Math.abs(data[idx + 2] - targetB) + Math.abs(data[idx + 3] - targetA);
      
      if (diff <= 32) {
        data[idx] = fillR;
        data[idx + 1] = fillG;
        data[idx + 2] = fillB;
        data[idx + 3] = fillA;

        if (cx > 0) queue.push([cx - 1, cy]);
        if (cx < canvasWidth - 1) queue.push([cx + 1, cy]);
        if (cy > 0) queue.push([cx, cy - 1]);
        if (cy < canvasHeight - 1) queue.push([cx, cy + 1]);
      }
    }

    ctx.putImageData(imgData, 0, 0);
    compositeCanvas();
    saveHistory();
  };

  const snapCoordinate = (pt: { x: number; y: number }): { x: number; y: number } => {
    let nx = pt.x;
    let ny = pt.y;
    const SNAP_THRESH = 10 / scale; // 10px screen threshold

    if (snapToGrid && gridSize > 0) {
      const gx = Math.round(pt.x / gridSize) * gridSize;
      const gy = Math.round(pt.y / gridSize) * gridSize;
      if (Math.abs(pt.x - gx) < SNAP_THRESH) nx = gx;
      if (Math.abs(pt.y - gy) < SNAP_THRESH) ny = gy;
    }

    if (snapToGuides) {
      guides.forEach(g => {
        if (g.axis === 'x' && Math.abs(pt.x - g.pos) < SNAP_THRESH) nx = g.pos;
        if (g.axis === 'y' && Math.abs(pt.y - g.pos) < SNAP_THRESH) ny = g.pos;
      });
    }
    return { x: nx, y: ny };
  };

  const getCanvasCoords = (clientX: number, clientY: number, applySnapping = false): { x: number; y: number } => {
    const viewport = viewportRef.current;
    if (!viewport) return { x: 0, y: 0 };
    const rect = viewport.getBoundingClientRect();
    let x = clientX - rect.left - panX;
    let y = clientY - rect.top - panY;
    const rad = (-rotation * Math.PI) / 180;
    const rx = x * Math.cos(rad) - y * Math.sin(rad);
    const ry = x * Math.sin(rad) + y * Math.cos(rad);
    const raw = { x: rx / scale, y: ry / scale };
    
    if (applySnapping || activeTool === 'select' || activeTool === 'panel' || activeTool === 'transform') {
      return snapCoordinate(raw);
    }
    return raw;
  };


  const stabilizeCoords = (newPoint: { x: number; y: number }): { x: number; y: number } => {
    if (stabilization === 0) return newPoint;
    const buffer = stabilizationBuffer.current;
    buffer.push(newPoint);
    if (buffer.length > stabilization) {
      buffer.shift();
    }
    let sumX = 0;
    let sumY = 0;
    buffer.forEach(p => {
      sumX += p.x;
      sumY += p.y;
    });
    return { x: sumX / buffer.length, y: sumY / buffer.length };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const coords = getCanvasCoords(e.clientX, e.clientY);

    if (e.button === 1 || (e.button === 0 && e.shiftKey && e.altKey)) {
      setIsRotating(true);
      const viewport = viewportRef.current;
      if (viewport) {
        const rect = viewport.getBoundingClientRect();
        const cx = rect.left + panX;
        const cy = rect.top + panY;
        rotateStartAngle.current = Math.atan2(e.clientY - cy, e.clientX - cx) * 180 / Math.PI - rotation;
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    } else if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      setIsPanning(true);
      panStart.current = { x: e.clientX, y: e.clientY };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (activeTool === 'eyedropper') {
      pickColorFromCanvas(coords.x, coords.y);
      return;
    }

    if (activeTool === 'fill') {
      triggerFloodFill(coords.x, coords.y);
      return;
    }

    if (activeTool === 'transform' && transformState.isActive) {
      if (transformState.activeHandle) {
        setTransformState({ ...transformState, activeHandle: null });
        lastPoint.current = null;
      }
      return;
    }

    if (activeTool === 'brush' || activeTool === 'eraser') {
      const activeLayer = layers.find(l => l.id === activeLayerId);
      if (!activeLayer) return;
      isDrawing.current = true;
      
      stabilizationBuffer.current = [];
      const smoothed = stabilizeCoords(coords);
      lastPoint.current = smoothed;
      
      const pressure = e.pointerType === 'pen' ? e.pressure : 1.0;
      drawSymmetricalStamps(activeLayer.ctx, smoothed, smoothed, brushSize, brushOpacity, brushHardness, pressure);
      compositeCanvas();
    } else if (activeTool === 'select') {
      setSelectionStart(coords);
      setSelectionRect({ x: coords.x, y: coords.y, w: 0, h: 0 });
      setSelectionPoints([]);
      setHasSelection(true);
    } else if (activeTool === 'lasso') {
      setSelectionStart(coords);
      setLassoActivePoints([coords]);
      setSelectionPoints([coords]);
      setHasSelection(true);
    } else if (activeTool === 'panel') {
      setSelectionStart(coords);
    } else if (activeTool === 'bubble') {
      let tailSelected = false;
      let bubbleSelected = false;
      
      bubbles.forEach(b => {
        const dist = Math.hypot(coords.x - b.tailX, coords.y - b.tailY);
        if (dist < 12) {
          setDraggedTailId(b.id);
          setActiveBubbleId(b.id);
          tailSelected = true;
        } else {
          const inX = Math.abs(coords.x - b.x) < b.w / 2;
          const inY = Math.abs(coords.y - b.y) < b.h / 2;
          if (inX && inY) {
            setActiveBubbleId(b.id);
            bubbleSelected = true;
          }
        }
      });
      
      if (!tailSelected && !bubbleSelected) {
        setSelectionStart(coords);
      }
    }

    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isDraggingGuide) {
      // preview could be drawn but for simplicity just wait for mouse up
      return;
    }
    const coords = getCanvasCoords(e.clientX, e.clientY);
    setCursorPos(coords);

    if (isRotating) {
      const viewport = viewportRef.current;
      if (viewport) {
        const rect = viewport.getBoundingClientRect();
        const cx = rect.left + panX;
        const cy = rect.top + panY;
        const angle = Math.atan2(e.clientY - cy, e.clientX - cx) * 180 / Math.PI;
        setRotation(angle - rotateStartAngle.current);
      }
      return;
    }

    if (isPanning) {
      const dx = e.clientX - panStart.current.x;
      const dy = e.clientY - panStart.current.y;
      setPanX(panX + dx);
      setPanY(panY + dy);
      panStart.current = { x: e.clientX, y: e.clientY };
      return;
    }

    if (activeTool === 'transform' && transformState.isActive && transformState.activeHandle && lastPoint.current) {
      const dx = coords.x - lastPoint.current.x;
      const dy = coords.y - lastPoint.current.y;
      
      const ts = { ...transformState };
      const { x, y, width, height, rotation } = ts;
      
      if (ts.activeHandle === 'move') {
        ts.x += dx;
        ts.y += dy;
      } else if (ts.activeHandle === 'rotate') {
        const angle1 = Math.atan2(lastPoint.current.y - y, lastPoint.current.x - x);
        const angle2 = Math.atan2(coords.y - y, coords.x - x);
        ts.rotation += (angle2 - angle1);
      } else {
        // scale
        const cosR = Math.cos(-rotation);
        const sinR = Math.sin(-rotation);
        const lx = dx * cosR - dy * sinR;
        const ly = dx * sinR + dy * cosR;

        // adjust scale based on handle direction
        let dw = 0, dh = 0;
        if (ts.activeHandle && ts.activeHandle.includes('e')) dw = lx;
        if (ts.activeHandle && ts.activeHandle.includes('w')) dw = -lx;
        if (ts.activeHandle && ts.activeHandle.includes('s')) dh = ly;
        if (ts.activeHandle && ts.activeHandle.includes('n')) dh = -ly;

        // We want scale relative to original width, which is `width`
        // current visual width = width * scaleX
        // new visual width = current visual width + dw
        // new scaleX = new visual width / width
        
        // Actually, if we scale from one side, the center `x` also moves!
        // To keep it simple, we scale from the center (like holding Alt in Photoshop) for now.
        // Wait, scaling from the center means `dw` is doubled.
        ts.scaleX += (dw * 2) / width;
        ts.scaleY += (dh * 2) / height;
      }
      
      setTransformState(ts);
      lastPoint.current = coords;
      return;
    }

    if ((activeTool === 'brush' || activeTool === 'eraser') && isDrawing.current && lastPoint.current) {
      const activeLayer = layers.find(l => l.id === activeLayerId);
      if (!activeLayer) return;
      const pressure = e.pointerType === 'pen' ? e.pressure : 1.0;
      const smoothed = stabilizeCoords(coords);
      drawSymmetricalStamps(activeLayer.ctx, lastPoint.current, smoothed, brushSize, brushOpacity, brushHardness, pressure);
      lastPoint.current = smoothed;
      compositeCanvas();
    } else if (activeTool === 'select' && selectionStart) {
      const w = coords.x - selectionStart.x;
      const h = coords.y - selectionStart.y;
      setSelectionRect({
        x: w < 0 ? coords.x : selectionStart.x,
        y: h < 0 ? coords.y : selectionStart.y,
        w: Math.abs(w),
        h: Math.abs(h)
      });
    } else if (activeTool === 'lasso' && selectionStart) {
      // Throttle points: append coordinates only if mouse moved by at least 3px
      const lastPt = lassoActivePoints[lassoActivePoints.length - 1];
      if (!lastPt || Math.hypot(coords.x - lastPt.x, coords.y - lastPt.y) > 3) {
        const updated = [...lassoActivePoints, coords];
        setLassoActivePoints(updated);
        setSelectionPoints(updated);
      }
    } else if (activeTool === 'bubble' && draggedTailId) {
      setBubbles(bubbles.map(b => b.id === draggedTailId ? { ...b, tailX: coords.x, tailY: coords.y } : b));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isDraggingGuide) {
      const coords = getCanvasCoords(e.clientX, e.clientY);
      setGuides([...guides, { axis: isDraggingGuide, pos: isDraggingGuide === 'x' ? coords.x : coords.y }]);
      setIsDraggingGuide(null);
      return;
    }
    setIsPanning(false);
    setIsRotating(false);
    isDrawing.current = false;
    lastPoint.current = null;

    const coords = getCanvasCoords(e.clientX, e.clientY);

    if (activeTool === 'transform' && transformState.isActive) {
      if (transformState.activeHandle) {
        setTransformState({ ...transformState, activeHandle: null });
        lastPoint.current = null;
      }
      return;
    }

    if (activeTool === 'brush' || activeTool === 'eraser') {
      saveHistory();
    } else if (activeTool === 'select' && selectionStart) {
      setSelectionStart(null);
      if (selectionRect && (selectionRect.w < 5 || selectionRect.h < 5)) {
        setHasSelection(false);
        setSelectionRect(null);
      }
    } else if (activeTool === 'lasso' && selectionStart) {
      setSelectionStart(null);
      setLassoActivePoints([]);
      if (selectionPoints.length < 4) {
        setHasSelection(false);
        setSelectionPoints([]);
      } else {
        // Automatically close selection loop path (Auto connect last point to first)
        const closedPoints = [...selectionPoints, selectionPoints[0]];
        setSelectionPoints(closedPoints);
      }
    } else if (activeTool === 'panel' && selectionStart) {
      const dx = coords.x - selectionStart.x;
      const dy = coords.y - selectionStart.y;
      const targetIdx = panels.findIndex(p => 
        selectionStart.x >= p.x && selectionStart.x <= p.x + p.w &&
        selectionStart.y >= p.y && selectionStart.y <= p.y + p.h
      );

      if (targetIdx !== -1) {
        const target = panels[targetIdx];
        const newPanels = [...panels];
        const isHorizontal = Math.abs(dx) > Math.abs(dy);

        if (isHorizontal) {
          const splitX = selectionStart.x;
          const w1 = splitX - target.x - gutterSize/2;
          const w2 = target.x + target.w - splitX - gutterSize/2;
          if (w1 > 20 && w2 > 20) {
            newPanels.splice(targetIdx, 1, 
              { id: Math.random().toString(), x: target.x, y: target.y, w: w1, h: target.h },
              { id: Math.random().toString(), x: splitX + gutterSize/2, y: target.y, w: w2, h: target.h }
            );
          }
        } else {
          const splitY = selectionStart.y;
          const h1 = splitY - target.y - gutterSize/2;
          const h2 = target.y + target.h - splitY - gutterSize/2;
          if (h1 > 20 && h2 > 20) {
            newPanels.splice(targetIdx, 1, 
              { id: Math.random().toString(), x: target.x, y: target.y, w: target.w, h: h1 },
              { id: Math.random().toString(), x: target.x, y: splitY + gutterSize/2, w: target.w, h: h2 }
            );
          }
        }
        setPanels(newPanels);
      }
      setSelectionStart(null);
    } else if (activeTool === 'bubble') {
      if (draggedTailId) {
        setDraggedTailId(null);
      } else if (selectionStart) {
        const w = Math.max(80, Math.abs(coords.x - selectionStart.x));
        const h = Math.max(60, Math.abs(coords.y - selectionStart.y));
        const newBubble: SpeechBubble = {
          id: Math.random().toString(),
          text: 'Speech',
          x: (coords.x + selectionStart.x) / 2,
          y: (coords.y + selectionStart.y) / 2,
          w,
          h,
          tailX: coords.x + 40,
          tailY: coords.y + 80,
          shape: bubbleShape,
          fontSize: 18
        };
        setBubbles([...bubbles, newBubble]);
        setActiveBubbleId(newBubble.id);
        setSelectionStart(null);
      }
    }

    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  // Eyedropper: Sample color from composited output respecting opacity/blending
  const pickColorFromCanvas = (cx: number, cy: number) => {
    const mainCanvas = mainCanvasRef.current;
    if (!mainCanvas) return;
    const ctx = mainCanvas.getContext('2d');
    if (!ctx) return;
    const pixel = ctx.getImageData(cx, cy, 1, 1).data;
    const hex = rgbToHex(pixel[0], pixel[1], pixel[2]);
    
    if (activeColorSlot === 'primary') setPrimaryColor(hex);
    else setSecondaryColor(hex);
    
    handleToolSelect('brush');
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.15 : 0.85;
    setScale(Math.max(0.1, Math.min(8.0, scale * zoomFactor)));
  };

  const exportCanvasPNG = () => {
    const mainCanvas = mainCanvasRef.current;
    if (!mainCanvas) return;
    const link = document.createElement('a');
    link.download = 'sloppainty-export.png';
    link.href = mainCanvas.toDataURL('image/png');
    link.click();
  };

  const resetToNewProject = () => {
    if (confirm("Are you sure you want to start a new project? All unsaved edits will be lost.")) {
      const defaultLayer = createNewLayer('Background Paper');
      defaultLayer.ctx.fillStyle = '#ffffff';
      defaultLayer.ctx.fillRect(0, 0, canvasWidth, canvasHeight);
      
      const lineLayer = createNewLayer('Line Art');
    defaultLayer.type = 'layer';
    defaultLayer.parentId = null;
    lineLayer.type = 'layer';
    lineLayer.parentId = null;
      setLayers([lineLayer, defaultLayer]);
      setActiveLayerId(lineLayer.id);
      setPanels([{ id: 'root', x: 50, y: 50, w: 1100, h: 1100 }]);
      setBubbles([]);
      setActiveBubbleId(null);
      setHistory([]);
      setHistoryIndex(-1);
    }
  };

  // ZIP Save Project (.slop)
  const saveProjectSlop = async () => {
    try {
      const zip = new JSZip();
      
      const updatedPages = await syncActivePageToPages();
      setPages(updatedPages);

      const manifest = {
        version: "2.0",
        canvasWidth,
        canvasHeight,
        pageOrder: updatedPages.map(p => p.id),
        lastModified: new Date().toISOString(),
        thumbnailPath: "thumbnail.png"
      };
      zip.file("manifest.json", JSON.stringify(manifest, null, 2));

      if (updatedPages.length > 0 && updatedPages[0].thumbnailUrl) {
        try {
          const resp = await fetch(updatedPages[0].thumbnailUrl);
          const blob = await resp.blob();
          zip.file("thumbnail.png", blob);
        } catch (e) {}
      }

      const materialsFolder = zip.folder("materials")!;
      if (brushTexture && brushTexture.startsWith("/imported_assets/")) {
        const filename = brushTexture.split("/").pop();
        if (filename) {
          try {
            const resp = await fetch(brushTexture);
            const blob = await resp.blob();
            materialsFolder.file(filename, blob);
          } catch (e) {
            console.error("Failed to copy brush texture into materials ZIP:", e);
          }
        }
      }

      const pagesFolder = zip.folder("pages")!;
      for (const p of updatedPages) {
        const pFolder = pagesFolder.folder(p.id)!;
        
        const layersMeta = p.layers.map(l => ({
          id: l.id,
          name: l.name,
          type: l.type,
          parentId: l.parentId,
          expanded: l.expanded,
          clipped: l.clipped,
          locked: l.locked,
          opacity: l.opacity,
          blendMode: l.blendMode,
          visible: l.visible,
          isScreentone: l.isScreentone,
          screentoneDensity: l.screentoneDensity,
          screentoneAngle: l.screentoneAngle
        }));
        pFolder.file("layers.json", JSON.stringify(layersMeta, null, 2));

        const tonesMeta: Record<string, any> = {};
        p.layers.forEach(l => {
          tonesMeta[l.id] = {
            screentoneDensity: l.screentoneDensity,
            screentoneAngle: l.screentoneAngle
          };
        });
        pFolder.file("tones.json", JSON.stringify(tonesMeta, null, 2));

        pFolder.file("panels.json", JSON.stringify({ panels: p.panels, gutterSize: p.gutterSize }, null, 2));
        pFolder.file("bubbles.json", JSON.stringify(p.bubbles, null, 2));
        
        pFolder.file("meta.json", JSON.stringify({ id: p.id, name: p.name, thumbnailUrl: p.thumbnailUrl }, null, 2));

        const layersImgFolder = pFolder.folder("layers")!;
        for (const layer of p.layers) {
          const blob = await new Promise<Blob | null>(resolve => layer.canvas.toBlob(resolve, 'image/png'));
          if (blob) {
            layersImgFolder.file(`layer_${layer.id}.png`, blob);
          }
        }
      }

      const content = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(content);
      const link = document.createElement("a");
      link.href = url;
      link.download = "project.slop";
      link.click();
      URL.revokeObjectURL(url);

      localStorage.setItem('last_manual_save_timestamp', Date.now().toString());
    } catch (err: any) {
      alert(`Project save failed: ${err.message}`);
    }
  };

  // ZIP Load Project (.slop)
  const handleOpenProjectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const zip = await JSZip.loadAsync(file);

      const manifestFile = zip.file("manifest.json");
      if (!manifestFile) {
        throw new Error("Missing format manifest.json");
      }
      const manifest = JSON.parse(await manifestFile.async("string"));
      
      const loadedPages: Page[] = [];

      if (manifest.version === "1.0") {
        // Legacy single-page format fallback
        const layersFile = zip.file("layers.json");
        const layersMeta = JSON.parse(await layersFile!.async("string"));
        const panelsFile = zip.file("panels.json");
        const panelsMeta = panelsFile ? JSON.parse(await panelsFile.async("string")) : { panels: [], gutterSize: 16 };
        const bubblesFile = zip.file("bubbles.json");
        const parsedBubbles = bubblesFile ? JSON.parse(await bubblesFile.async("string")) : [];

        const loadedLayers: Layer[] = [];
        for (const meta of layersMeta) {
          const imgFile = zip.file(`layers/layer_${meta.id}.png`);
          const imgBlob = await imgFile!.async("blob");
          const imgUrl = URL.createObjectURL(imgBlob);
          const layer = createNewLayer(meta.name);
          layer.id = meta.id;
          layer.opacity = meta.opacity;
          layer.blendMode = meta.blendMode;
          layer.visible = meta.visible;
          layer.isScreentone = meta.isScreentone;
          layer.screentoneDensity = meta.screentoneDensity;
          layer.screentoneAngle = meta.screentoneAngle;
          await new Promise<void>((resolve) => {
            const img = new Image();
            img.src = imgUrl;
            img.onload = () => { layer.ctx.drawImage(img, 0, 0); URL.revokeObjectURL(imgUrl); resolve(); };
          });
          loadedLayers.push(layer);
        }
        
        loadedPages.push({
          id: Math.random().toString(36).substring(7),
          name: "Page 1",
          layers: loadedLayers,
          panels: panelsMeta.panels || [],
          gutterSize: panelsMeta.gutterSize || 16,
          bubbles: parsedBubbles,
          thumbnailUrl: ''
        });

      } else if (manifest.version === "2.0") {
        const pageOrder: string[] = manifest.pageOrder || [];
        for (const pid of pageOrder) {
          const pFolder = zip.folder(`pages/${pid}`);
          if (!pFolder) continue;
          
          const metaJson = JSON.parse(await pFolder.file("meta.json")!.async("string"));
          const layersMeta = JSON.parse(await pFolder.file("layers.json")!.async("string"));
          const panelsFile = pFolder.file("panels.json");
          const panelsMeta = panelsFile ? JSON.parse(await panelsFile.async("string")) : { panels: [], gutterSize: 16 };
          const bubblesFile = pFolder.file("bubbles.json");
          const parsedBubbles = bubblesFile ? JSON.parse(await bubblesFile.async("string")) : [];

          const loadedLayers: Layer[] = [];
          for (const lmeta of layersMeta) {
            let layer: Layer;
            if (lmeta.type === 'group') {
              layer = createNewGroup(lmeta.name);
              layer.expanded = lmeta.expanded !== false;
            } else {
              layer = createNewLayer(lmeta.name, lmeta.parentId || null);
            }
            
            layer.id = lmeta.id;
            layer.parentId = lmeta.parentId || null;
            layer.clipped = lmeta.clipped || false;
            layer.locked = lmeta.locked || false;
            layer.opacity = lmeta.opacity;
            layer.blendMode = lmeta.blendMode;
            layer.visible = lmeta.visible;
            layer.isScreentone = lmeta.isScreentone;
            layer.screentoneDensity = lmeta.screentoneDensity;
            layer.screentoneAngle = lmeta.screentoneAngle;
            
            const imgFile = pFolder.file(`layers/layer_${lmeta.id}.png`);
            if (imgFile) {
              const imgBlob = await imgFile.async("blob");
              const imgUrl = URL.createObjectURL(imgBlob);
              await new Promise<void>((resolve) => {
                const img = new Image();
                img.src = imgUrl;
                img.onload = () => { layer.ctx.drawImage(img, 0, 0); URL.revokeObjectURL(imgUrl); resolve(); };
                img.onerror = () => resolve(); // Ignore errors if image fails
              });
            }
            loadedLayers.push(layer);
          }

          loadedPages.push({
            id: metaJson.id,
            name: metaJson.name,
            thumbnailUrl: metaJson.thumbnailUrl || '',
            layers: loadedLayers,
            panels: panelsMeta.panels || [],
            gutterSize: panelsMeta.gutterSize || 16,
            bubbles: parsedBubbles
          });
        }
      } else {
        throw new Error(`Incompatible manifest version: ${manifest.version}`);
      }

      setPages(loadedPages);
      if (loadedPages.length > 0) {
        const targetPage = loadedPages[0];
        setActivePageId(targetPage.id);
        setLayers(targetPage.layers);
        if (targetPage.layers.length > 0) setActiveLayerId(targetPage.layers[0].id);
        else setActiveLayerId('');
        setPanels(targetPage.panels);
        setBubbles(targetPage.bubbles);
        setGutterSize(targetPage.gutterSize);
      }
      setHistory([]);
      setHistoryIndex(-1);

    } catch (err: any) {
      alert(`Project load failed: ${err.message}`);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  // Swatch saving & Palette management
  const addCurrentColorToPalette = () => {
    const hex = activeColorSlot === 'primary' ? primaryColor : secondaryColor;
    const newPalettes = palettes.map((p, idx) => {
      if (idx === activePaletteIndex) {
        if (p.colors.includes(hex)) return p;
        return { ...p, colors: [...p.colors, hex] };
      }
      return p;
    });
    setPalettes(newPalettes);
    localStorage.setItem('sloppainty_palettes', JSON.stringify(newPalettes));
  };

  const removeColorFromPalette = (hex: string) => {
    const newPalettes = palettes.map((p, idx) => {
      if (idx === activePaletteIndex) {
        return { ...p, colors: p.colors.filter(c => c !== hex) };
      }
      return p;
    });
    setPalettes(newPalettes);
    localStorage.setItem('sloppainty_palettes', JSON.stringify(newPalettes));
  };

  const createNewPalette = () => {
    const name = prompt("Enter new palette name:");
    if (!name) return;
    const newPal = { name, colors: [] };
    const updated = [...palettes, newPal];
    setPalettes(updated);
    setActivePaletteIndex(updated.length - 1);
    localStorage.setItem('sloppainty_palettes', JSON.stringify(updated));
  };

  const deleteActivePalette = () => {
    if (palettes.length <= 1) {
      alert("Cannot delete the only palette.");
      return;
    }
    if (confirm(`Delete palette "${palettes[activePaletteIndex].name}"?`)) {
      const updated = palettes.filter((_, idx) => idx !== activePaletteIndex);
      setPalettes(updated);
      setActivePaletteIndex(0);
      localStorage.setItem('sloppainty_palettes', JSON.stringify(updated));
    }
  };

  const renderLayerTree = (parentId: string | null, depth: number): React.ReactNode => {
    const children = layers.filter(l => l.parentId === parentId);
    if (children.length === 0) return null;
    return children.map((layer) => {
      const isGroup = layer.type === 'group';
    

  return (
        <React.Fragment key={layer.id}>
          <div 
            className={`flex flex-col p-3 rounded-lg border transition ${activeLayerId === layer.id ? 'bg-[#181822] border-[#6c5ce7] shadow' : 'bg-[#121215] border-[#202026] hover:border-[#383842]'} ${layer.clipped ? 'border-l-4 border-l-[#ff4757]' : 'border-l-4 border-l-transparent'}`}
            style={{ marginLeft: `${depth * 16}px` }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <button onClick={() => setLayers(layers.map(l => l.id === layer.id ? { ...l, visible: !l.visible } : l))} className="text-xs">{layer.visible ? '👁️' : '🕶️'}</button>
                <button onClick={() => setLayers(layers.map(l => l.id === layer.id ? { ...l, locked: !l.locked } : l))} className="text-xs">{layer.locked ? '🔒' : '🔓'}</button>
                
                {isGroup && (
                  <button onClick={() => setLayers(layers.map(l => l.id === layer.id ? { ...l, expanded: !l.expanded } : l))} className="text-xs text-[#a29bfe] font-bold">
                    {layer.expanded ? '▼' : '▶'}
                  </button>
                )}
                
                {editingLayerId === layer.id ? (
                  <input
                    type="text"
                    value={renameValue}
                    onChange={e => setRenameValue(e.target.value)}
                    onBlur={() => saveRenameLayer(layer.id)}
                    onKeyDown={e => e.key === 'Enter' && saveRenameLayer(layer.id)}
                    className="bg-[#0b0c10] text-xs font-semibold px-1 py-0.5 rounded border border-[#6c5ce7] w-24 focus:outline-none font-Outfit"
                    autoFocus
                  />
                ) : (
                  <span 
                    className={`text-xs font-bold cursor-pointer ${activeLayerId === layer.id ? 'text-[#fff]' : 'text-[#8c8c9a]'}`} 
                    onDoubleClick={() => startRenameLayer(layer.id, layer.name)}
                    onClick={() => setActiveLayerId(layer.id)}
                    title="Double click to rename"
                  >
                    {isGroup ? '📁 ' : ''}{layer.name}
                  </span>
                )}
              </div>
              
              <div className="flex space-x-1 font-Outfit">
                <button onClick={() => indentLayer(layer.id)} title="Move Into Folder Above" className="px-1.5 py-0.5 text-[10px] bg-[#222228] hover:bg-[#2d2d36] rounded font-bold">↳</button>
                <button onClick={() => outdentLayer(layer.id)} title="Move Out Of Folder" className="px-1.5 py-0.5 text-[10px] bg-[#222228] hover:bg-[#2d2d36] rounded font-bold">↰</button>
                <button onClick={() => moveLayerFixed(layer.id, true)} title="Move Up" className="px-1.5 py-0.5 text-[10px] bg-[#222228] hover:bg-[#2d2d36] rounded font-bold">▲</button>
                <button onClick={() => moveLayerFixed(layer.id, false)} title="Move Down" className="px-1.5 py-0.5 text-[10px] bg-[#222228] hover:bg-[#2d2d36] rounded font-bold">▼</button>
                <button onClick={() => deleteLayerFixed(layer.id)} title="Delete Layer" className="px-1.5 py-0.5 text-[10px] bg-[#5a1818] rounded hover:bg-[#772222] font-bold">✕</button>
              </div>
            </div>

            {activeLayerId === layer.id && (
              <div className="flex flex-col mt-2.5 pt-2.5 border-t border-[#25252b] space-y-2.5">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] text-[#ff4757] flex items-center font-bold cursor-pointer">
                    <input type="checkbox" checked={layer.clipped} onChange={() => setLayers(layers.map(l => l.id === layer.id ? { ...l, clipped: !l.clipped } : l))} className="mr-1 accent-[#ff4757]" />
                    ✂️ Clip to Layer Below
                  </label>
                </div>
                <div className="flex justify-between text-[11px] text-[#8c8c9a] font-medium">
                  <span>Opacity</span>
                  <span>{Math.round(layer.opacity * 100)}%</span>
                </div>
                <input type="range" min="0" max="100" value={layer.opacity * 100} onChange={e => setLayers(layers.map(l => l.id === layer.id ? { ...l, opacity: parseInt(e.target.value) / 100 } : l))} className="w-full accent-[#6c5ce7]" />
                
                <div className="flex flex-col space-y-1">
                  <label className="text-[11px] text-[#8c8c9a] font-medium font-Outfit">Layer Blend Mode</label>
                  <select value={layer.blendMode} onChange={e => setLayers(layers.map(l => l.id === layer.id ? { ...l, blendMode: e.target.value as GlobalCompositeOperation } : l))} className="bg-[#121215] border border-[#2a2a32] text-xs rounded p-1.5 focus:outline-none focus:border-[#6c5ce7] font-medium font-Outfit">
                    <option value="source-over">Normal</option>
                    <option value="multiply">Multiply</option>
                    <option value="screen">Screen</option>
                    <option value="overlay">Overlay</option>
                    <option value="lighter">Linear Dodge (Add)</option>
                    <option value="color-dodge">Color Dodge</option>
                    <option value="soft-light">Soft Light</option>
                    <option value="hard-light">Hard Light</option>
                    <option value="difference">Difference</option>
                    <option value="darken">Darken</option>
                    <option value="lighten">Lighten</option>
                  </select>
                </div>

                {!isGroup && (
                  <>
                    <div className="flex items-center justify-between mt-1">
                      <label className="text-[11px] text-[#8c8c9a] flex items-center font-bold cursor-pointer">
                        <input type="checkbox" checked={layer.isScreentone} onChange={() => toggleScreentone(layer.id)} className="mr-1 accent-[#6c5ce7]" />
                        Halftone Screentone
                      </label>
                    </div>

                    {layer.isScreentone && (
                      <div className="flex flex-col space-y-2 mt-1.5 bg-[#0b0b0e] p-2 rounded border border-[#1e1e24]">
                        <div className="flex justify-between text-[10px] text-[#8c8c9a] font-medium">
                          <span>Tone Frequency</span>
                          <span>{layer.screentoneDensity}</span>
                        </div>
                        <input type="range" min="10" max="95" value={layer.screentoneDensity} onChange={e => setLayers(layers.map(l => l.id === layer.id ? { ...l, screentoneDensity: parseInt(e.target.value) } : l))} className="w-full accent-[#6c5ce7]" />

                        <div className="flex justify-between text-[10px] text-[#8c8c9a] font-medium">
                          <span>Rotation Angle</span>
                          <span>{layer.screentoneAngle}°</span>
                        </div>
                        <input type="range" min="0" max="90" value={layer.screentoneAngle} onChange={e => setLayers(layers.map(l => l.id === layer.id ? { ...l, screentoneAngle: parseInt(e.target.value) } : l))} className="w-full accent-[#6c5ce7]" />
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          {isGroup && layer.expanded && renderLayerTree(layer.id, depth + 1)}
        </React.Fragment>
      );
    });
  };




  const exportProject = async () => {
    const scaleFactor = exportDpi / 72;
    const expWidth = canvasWidth * scaleFactor;
    const expHeight = canvasHeight * scaleFactor;
    
    const pagesToExport = await syncActivePageToPages();
    
    let pdf: any = null;
    const zip = new JSZip();
    
    if (exportFormat === 'pdf') {
      pdf = new jsPDF({
        orientation: expWidth > expHeight ? 'landscape' : 'portrait',
        unit: 'px',
        format: [expWidth, expHeight]
      });
    }

    for (let i = 0; i < pagesToExport.length; i++) {
      const page = pagesToExport[i];
      
      const outCanvas = document.createElement('canvas');
      outCanvas.width = expWidth;
      outCanvas.height = expHeight;
      const ctx = outCanvas.getContext('2d')!;
      
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, expWidth, expHeight);
      
      ctx.scale(scaleFactor, scaleFactor);
      
      // Render layers
      const roots = page.layers.filter(l => l.parentId === null);
      const reversed = roots.slice().reverse();
      
      for (let k = 0; k < reversed.length; k++) {
        const baseLayer = reversed[k];
        if (baseLayer.clipped) continue;
        if (!baseLayer.visible) {
          let j = k + 1;
          while (j < reversed.length && reversed[j].clipped) j++;
          k = j - 1;
          continue;
        }

        // We need a mini getLayerPixels for the export
        const getExpLayerPixels = (layer: Layer) => {
          if (!layer.isScreentone) return layer.canvas;
          const toneCanvas = document.createElement('canvas');
          toneCanvas.width = canvasWidth; toneCanvas.height = canvasHeight;
          const toneCtx = toneCanvas.getContext('2d')!;
          
          const d = Math.max(4, 100 - layer.screentoneDensity);
          const patCanvas = document.createElement('canvas');
          patCanvas.width = d; patCanvas.height = d;
          const patCtx = patCanvas.getContext('2d')!;
          patCtx.fillStyle = '#ffffff'; patCtx.fillRect(0, 0, d, d);
          patCtx.fillStyle = '#000000'; patCtx.beginPath(); patCtx.arc(d/2, d/2, d/4, 0, Math.PI * 2); patCtx.fill();
          
          toneCtx.save();
          toneCtx.translate(canvasWidth/2, canvasHeight/2);
          toneCtx.rotate((layer.screentoneAngle * Math.PI) / 180);
          toneCtx.translate(-canvasWidth/2, -canvasHeight/2);
          const pattern = toneCtx.createPattern(patCanvas, 'repeat')!;
          toneCtx.fillStyle = pattern;
          toneCtx.fillRect(0, 0, canvasWidth, canvasHeight);
          toneCtx.restore();

          const maskCanvas = document.createElement('canvas');
          maskCanvas.width = canvasWidth; maskCanvas.height = canvasHeight;
          const maskCtx = maskCanvas.getContext('2d')!;
          maskCtx.drawImage(layer.canvas, 0, 0);
          maskCtx.globalCompositeOperation = 'source-in';
          maskCtx.drawImage(toneCanvas, 0, 0);
          return maskCanvas;
        };

        const basePixels = getExpLayerPixels(baseLayer);
        ctx.save();
        ctx.globalAlpha = baseLayer.opacity;
        ctx.globalCompositeOperation = baseLayer.blendMode;
        ctx.drawImage(basePixels, 0, 0);
        ctx.restore();

        let j = k + 1;
        while (j < reversed.length && reversed[j].clipped) {
          const clippedLayer = reversed[j];
          if (clippedLayer.visible) {
            const clippedPixels = getExpLayerPixels(clippedLayer);
            const maskedCanvas = document.createElement('canvas');
            maskedCanvas.width = canvasWidth; maskedCanvas.height = canvasHeight;
            const maskedCtx = maskedCanvas.getContext('2d')!;
            maskedCtx.drawImage(clippedPixels, 0, 0);
            maskedCtx.globalCompositeOperation = 'destination-in';
            maskedCtx.globalAlpha = baseLayer.opacity;
            maskedCtx.drawImage(basePixels, 0, 0);
            
            ctx.save();
            ctx.globalAlpha = clippedLayer.opacity;
            ctx.globalCompositeOperation = clippedLayer.blendMode;
            ctx.drawImage(maskedCanvas, 0, 0);
            ctx.restore();
          }
          j++;
        }
        k = j - 1;
      }

      // Draw Panels
      ctx.save();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 6;
      page.panels.forEach(p => {
        ctx.strokeRect(p.x, p.y, p.w, p.h);
      });
      ctx.restore();

      // Draw Bubbles
      ctx.save();
      page.bubbles.forEach(b => {
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 4;
        
        ctx.beginPath();
        if (b.shape === 'rect') {
          ctx.rect(b.x - b.w/2, b.y - b.h/2, b.w, b.h);
        } else {
          ctx.ellipse(b.x, b.y, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
        }
        ctx.fill(); ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        const angle = Math.atan2(b.tailY - b.y, b.tailX - b.x);
        const bx1 = b.x + (b.w/2 - 10) * Math.cos(angle - 0.25);
        const by1 = b.y + (b.h/2 - 10) * Math.sin(angle - 0.25);
        const bx2 = b.x + (b.w/2 - 10) * Math.cos(angle + 0.25);
        const by2 = b.y + (b.h/2 - 10) * Math.sin(angle + 0.25);
        ctx.moveTo(bx1, by1); ctx.lineTo(b.tailX, b.tailY); ctx.lineTo(bx2, by2);
        ctx.closePath(); ctx.fill(); ctx.stroke();

        ctx.beginPath();
        if (b.shape === 'rect') ctx.rect(b.x - b.w/2, b.y - b.h/2, b.w, b.h);
        else ctx.ellipse(b.x, b.y, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();

        ctx.fillStyle = '#000000';
        ctx.font = `600 ${b.fontSize || 18}px Outfit, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(b.text, b.x, b.y);
      });
      ctx.restore();

      const imgData = outCanvas.toDataURL('image/png');
      
      if (exportFormat === 'pdf') {
        if (i > 0) pdf.addPage([expWidth, expHeight], expWidth > expHeight ? 'landscape' : 'portrait');
        pdf.addImage(imgData, 'PNG', 0, 0, expWidth, expHeight);
      } else {
        const base64Data = imgData.replace(/^data:image\/png;base64,/, "");
        zip.file(`Page_${String(i+1).padStart(3, '0')}.png`, base64Data, {base64: true});
      }
    }
    
    if (exportFormat === 'pdf') {
      pdf.save('Project.pdf');
    } else {
      const zipContent = await zip.generateAsync({type:"blob"});
      const url = URL.createObjectURL(zipContent);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Project_Pages.zip';
      a.click();
      URL.revokeObjectURL(url);
    }
    
    setShowExportModal(false);
  };


  const handleShortcutUpdate = (action: string, e: React.KeyboardEvent) => {
    e.preventDefault();
    if (e.key === 'Escape') {
      setListeningAction(null);
      return;
    }
    const newShortcuts = { ...shortcuts, [action]: e.key.toLowerCase() };
    setShortcuts(newShortcuts);
    localStorage.setItem('sloppainty_shortcuts', JSON.stringify(newShortcuts));
    setListeningAction(null);
  };

  const ShortcutsModalUI = showShortcutsModal ? (
    <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50">
      <div className="bg-[#121215] border border-[#2a2a35] p-6 rounded-xl w-[450px] flex flex-col space-y-6 shadow-2xl max-h-[80vh]">
        <h2 className="text-xl font-bold text-white flex items-center">
          <span className="mr-2">⌨️</span> Keyboard Shortcuts
        </h2>
        
        <div className="flex-1 overflow-y-auto pr-2 space-y-2">
          {Object.entries(shortcuts).map(([action, keyName]) => (
            <div key={action} className="flex items-center justify-between p-2 rounded hover:bg-[#1a1a20] transition">
              <span className="text-sm font-semibold text-[#8c8c9a] capitalize">{action.replace(/([A-Z])/g, ' $1').trim()}</span>
              <button 
                onClick={() => setListeningAction(action)}
                onKeyDown={(e) => { if (listeningAction === action) handleShortcutUpdate(action, e); }}
                className={`w-24 px-3 py-1.5 text-xs rounded border font-mono uppercase text-center transition-all focus:outline-none ${listeningAction === action ? 'bg-[#6c5ce7] border-[#8e82f3] text-white shadow-[0_0_10px_rgba(108,92,231,0.5)]' : 'bg-[#202026] border-[#3a3a42] text-[#d1d1d6] hover:bg-[#2a2a35]'}`}
                autoFocus={listeningAction === action}
              >
                {listeningAction === action ? 'Press Key...' : keyName}
              </button>
            </div>
          ))}
        </div>
        
        <div className="flex justify-end pt-4 border-t border-[#2a2a35]">
          <button onClick={() => {
            const defaults = {
              brush: 'b', eraser: 'e', select: 's', lasso: 'l', fill: 'f', panel: 'p', bubble: 'g', eyedropper: 'i', transform: 't', swapColors: 'x', undo: 'z', redo: 'y', clearSelection: 'd'
            };
            setShortcuts(defaults);
            localStorage.setItem('sloppainty_shortcuts', JSON.stringify(defaults));
          }} className="px-4 py-2 text-sm text-[#ff4757] hover:bg-[#ff4757]/10 hover:text-[#ff6b81] font-semibold rounded transition mr-auto">Reset Defaults</button>
          
          <button onClick={() => setShowShortcutsModal(false)} className="px-6 py-2 text-sm bg-[#6c5ce7] hover:bg-[#5f4ed1] text-white font-bold rounded shadow-lg transition">Done</button>
        </div>
      </div>
    </div>
  ) : null;

  const ExportModalUI = showExportModal ? (
    <div className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50">
      <div className="bg-[#121215] border border-[#2a2a35] p-6 rounded-xl w-96 flex flex-col space-y-6">
        <h2 className="text-xl font-bold text-white">Export Project</h2>
        
        <div className="flex flex-col space-y-4">
          <div className="flex flex-col space-y-2">
            <label className="text-xs font-bold text-[#8c8c9a] uppercase">Format</label>
            <select value={exportFormat} onChange={e => setExportFormat(e.target.value as any)} className="bg-[#202026] text-white p-2 rounded">
              <option value="pdf">PDF (All Pages)</option>
              <option value="png">PNG (ZIP Archive)</option>
            </select>
          </div>
          
          <div className="flex flex-col space-y-2">
            <label className="text-xs font-bold text-[#8c8c9a] uppercase">Resolution (DPI)</label>
            <select value={exportDpi} onChange={e => setExportDpi(parseInt(e.target.value))} className="bg-[#202026] text-white p-2 rounded">
              <option value="72">Screen (72 DPI)</option>
              <option value="300">Print (300 DPI)</option>
              <option value="600">High Print (600 DPI)</option>
            </select>
            <p className="text-[10px] text-[#6c5ce7]">Canvas size will be scaled up by {exportDpi / 72}x.</p>
          </div>
        </div>
        
        <div className="flex justify-end space-x-3 pt-2">
          <button onClick={() => setShowExportModal(false)} className="px-4 py-2 text-sm text-[#8c8c9a] hover:text-white transition">Cancel</button>
          <button onClick={exportProject} className="px-4 py-2 text-sm bg-[#6c5ce7] hover:bg-[#5f4ed1] text-white font-bold rounded shadow-lg transition">Export</button>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div onDragOver={handleDragOver} onDrop={handleDrop} className="flex flex-col w-screen h-screen bg-[#09090b] text-[#f4f4f7] select-none overflow-hidden font-Outfit">
      
      <input 
        type="file" 
        ref={imageInputRef} 
        onChange={(e) => { if (e.target.files && e.target.files[0]) handleImportImage(e.target.files[0]); }} 
        accept="image/*" 
        className="hidden" 
      />

      <input 
        type="file" 
        ref={fileInputRef} 
        onChange={handleOpenProjectFile} 
        accept=".slop" 
        className="hidden" 
      />

      {/* 1. Header Bar */}
      <header className="flex items-center justify-between px-6 py-2.5 bg-[#121214] border-b border-[#222228] z-20 shadow-md">
        <div className="flex items-center space-x-4">
          <span className="text-xl font-bold tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-[#6c5ce7] to-[#a29bfe]">SLOPPAINTY</span>
          <div className="h-4 w-[1px] bg-[#2d2d34]" />
          
          {/* Dropdown Menu */}
          <div className="relative group">
            <button className="px-3.5 py-1.5 text-xs bg-[#1a1a20] hover:bg-[#25252e] rounded border border-[#2a2a35] transition font-bold font-Outfit flex items-center">
              File <span className="ml-1.5 text-[9px] text-[#a29bfe]">▼</span>
            </button>
            <div className="absolute left-0 mt-1 w-48 bg-[#121214] border border-[#2d2d35] rounded-lg shadow-2xl hidden group-hover:block z-30 overflow-hidden">
              <button onClick={resetToNewProject} className="w-full text-left px-4 py-2.5 text-xs text-[#d1d1d6] hover:bg-[#2a2a35] hover:text-white font-semibold transition">New Project</button>
              <button onClick={() => fileInputRef.current?.click()} className="w-full text-left px-4 py-2.5 text-xs text-[#d1d1d6] hover:bg-[#2a2a35] hover:text-white font-semibold transition">Open Project (.slop)</button>
              <div className="h-px bg-[#2d2d35] my-1" />
              <button onClick={() => setShowShortcutsModal(true)} className="w-full text-left px-4 py-2.5 text-xs text-[#d1d1d6] hover:bg-[#2a2a35] hover:text-white font-semibold transition">Keyboard Shortcuts...</button>
              <button onClick={saveProjectSlop} className="w-full text-left px-4 py-2.5 text-xs text-[#d1d1d6] hover:bg-[#2a2a35] hover:text-white font-semibold transition">Save Project (.slop)</button>
              <div className="border-t border-[#222228] my-0.5" />
              <button onClick={exportCanvasPNG} className="w-full text-left px-4 py-2.5 text-xs text-[#d1d1d6] hover:bg-[#2a2a35] hover:text-white font-semibold transition">Export PNG</button>
            </div>
          </div>
        </div>
        
        {/* Top Controls */}
        <div className="flex items-center space-x-3">
          <button onClick={triggerUndo} className="px-3.5 py-1.5 text-xs bg-[#1a1a20] hover:bg-[#25252e] active:bg-[#121215] rounded border border-[#2a2a35] transition font-medium font-Outfit">Undo (Ctrl+Z)</button>
          <button onClick={triggerRedo} className="px-3.5 py-1.5 text-xs bg-[#1a1a20] hover:bg-[#25252e] active:bg-[#121215] rounded border border-[#2a2a35] transition font-medium font-Outfit">Redo (Ctrl+Y)</button>
          <button onClick={() => { setScale(0.8); setPanX(300); setPanY(100); setRotation(0); }} className="px-3.5 py-1.5 text-xs bg-[#1a1a20] hover:bg-[#25252e] rounded border border-[#2a2a35] transition font-medium font-Outfit">Reset View</button>
          <button onClick={exportCanvasPNG} className="glow-button px-4 py-1.5 text-xs font-bold rounded transition font-Outfit">Export PNG</button>
        </div>
      </header>

      {/* 2. Main Workspace */}
      <div className="flex flex-1 w-full relative overflow-hidden">
        

        {/* Pages Sidebar (Far Left) */}
        <div className="absolute left-6 top-6 bottom-6 w-32 panel z-10 shadow-xl flex flex-col overflow-hidden bg-[#121215] border border-[#202026] rounded-xl">
          <div className="flex items-center justify-between p-3 border-b border-[#222228]">
            <h3 className="text-[10px] font-extrabold tracking-wider text-[#a29bfe] uppercase">Pages</h3>
            <button onClick={addNewPage} title="Add New Page" className="text-white hover:text-[#a29bfe] transition text-xs font-bold">+</button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-3">
            {pages.map((p) => {
              const isActive = p.id === activePageId;
            

  return (
                <div 
                  key={p.id}
                  onClick={() => switchPage(p.id)}
                  className={`relative flex flex-col items-center p-2 rounded cursor-pointer transition border ${isActive ? 'bg-[#1a1a20] border-[#6c5ce7] shadow-lg' : 'bg-[#0e0e11] border-[#1e1e24] hover:border-[#3a3a42]'}`}
                >
                  <button 
                    onClick={(e) => deletePage(p.id, e)} 
                    className="absolute top-1 right-1 text-[#4a4a52] hover:text-[#ff3838] w-4 h-4 flex items-center justify-center rounded-full hover:bg-[#2a2a32] text-[10px]"
                    title="Delete Page"
                  >×</button>
                  <span className="text-[9px] font-bold text-[#8c8c9a] mb-1.5">{p.name}</span>
                  <div className="w-24 h-24 bg-white rounded border border-[#222228] overflow-hidden flex items-center justify-center relative">
                    {(isActive && mainCanvasRef.current) ? (
                      <span className="text-[#a29bfe] text-[8px] font-bold z-10 bg-black/50 px-1 rounded">Active</span>
                    ) : p.thumbnailUrl ? (
                      <img src={p.thumbnailUrl} alt={p.name} className="w-full h-full object-contain bg-checkerboard" />
                    ) : (
                      <span className="text-[#555] text-[8px]">Empty</span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Left Toolbar */}
        <div className="absolute left-44 top-6 bottom-6 flex flex-col items-center py-5 px-2 w-14 panel z-10 shadow-xl justify-between">
          <div className="flex flex-col items-center space-y-3">
            <Tooltip text="Brush" shortcut={shortcuts.brush}><button onClick={() => handleToolSelect('brush')} className={`p-3 rounded-lg transition-all ${activeTool === 'brush' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>🖌️</button></Tooltip>
            <Tooltip text="Eraser" shortcut={shortcuts.eraser}><button onClick={() => handleToolSelect('eraser')} className={`p-3 rounded-lg transition-all ${activeTool === 'eraser' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>🧹</button></Tooltip>
            <Tooltip text="Color Picker" shortcut={shortcuts.eyedropper}><button onClick={() => handleToolSelect('eyedropper')} className={`p-3 rounded-lg transition-all ${activeTool === 'eyedropper' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>🧪</button></Tooltip>
            <Tooltip text="Bucket Fill" shortcut={shortcuts.fill}><button onClick={() => handleToolSelect('fill')} className={`p-3 rounded-lg transition-all ${activeTool === 'fill' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>🪣</button></Tooltip>
            <Tooltip text="Selection Mask" shortcut={shortcuts.select}><button onClick={() => handleToolSelect('select')} className={`p-3 rounded-lg transition-all ${activeTool === 'select' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>⬚</button></Tooltip>
            <Tooltip text="Lasso Selection" shortcut={shortcuts.lasso}><button onClick={() => handleToolSelect('lasso')} className={`p-3 rounded-lg transition-all ${activeTool === 'lasso' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>➰</button></Tooltip>
            <Tooltip text="Comic Frame Split" shortcut={shortcuts.panel}><button onClick={() => handleToolSelect('panel')} className={`p-3 rounded-lg transition-all ${activeTool === 'panel' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>田</button></Tooltip>
            <Tooltip text="Speech Bubble" shortcut={shortcuts.bubble}><button onClick={() => handleToolSelect('bubble')} className={`p-3 rounded-lg transition-all ${activeTool === 'bubble' ? 'bg-[#6c5ce7] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>💬</button></Tooltip>
            <Tooltip text="Transform" shortcut={shortcuts.transform}><button onClick={() => handleToolSelect('transform')} className={`p-3 rounded-lg transition-all ${activeTool === 'transform' ? 'bg-[#ff4757] text-white shadow-lg scale-105' : 'text-[#8c8c9a] hover:bg-[#2a2a35] hover:text-white'}`}>📐</button></Tooltip>
          </div>

          {/* CSP-style Dual Color Swatches */}
          <Tooltip text="Swap Colors" shortcut={shortcuts.swapColors}><div className="relative w-10 h-12 mt-4 cursor-pointer">
            <div 
              onClick={() => setActiveColorSlot('secondary')}
              style={{ backgroundColor: secondaryColor }} 
              className={`absolute right-0 bottom-0 w-7 h-7 rounded border ${activeColorSlot === 'secondary' ? 'border-[#6c5ce7] border-2 z-10' : 'border-[#3a3a42]'} transition shadow-md`}
            />
            <div 
              onClick={() => setActiveColorSlot('primary')}
              style={{ backgroundColor: primaryColor }} 
              className={`absolute left-0 top-0 w-7 h-7 rounded border ${activeColorSlot === 'primary' ? 'border-[#6c5ce7] border-2 z-10' : 'border-[#3a3a42]'} transition shadow-md`}
            />
          </div></Tooltip>
        </div>

        {/* Left Settings Sidebar */}
        <div className="absolute left-[250px] top-6 bottom-6 w-80 panel z-10 shadow-xl flex flex-col p-5 overflow-y-auto space-y-5">
          {(activeTool === 'brush' || activeTool === 'eraser') && (
            <div className="flex flex-col space-y-4">
              <h3 className="text-xs font-extrabold tracking-wider text-[#a29bfe] uppercase">{activeTool === 'eraser' ? 'Eraser Properties' : 'Brush Properties'}</h3>
              
              {/* Brush Category Sub-Tool Selector */}
              {activeTool === 'brush' && (
                <div className="flex space-x-1 p-1 bg-[#121215] rounded border border-[#202026] text-[11px] font-bold">
                  <button onClick={() => { setActiveBrushCategory('pen'); setBrushTexture(''); }} className={`flex-1 py-1 rounded ${activeBrushCategory === 'pen' ? 'bg-[#6c5ce7] text-white' : 'text-[#8c8c9a] hover:text-white'}`}>Pens</button>
                  <button onClick={() => { setActiveBrushCategory('pencil'); setBrushTexture('/textures/charcoal.png'); }} className={`flex-1 py-1 rounded ${activeBrushCategory === 'pencil' ? 'bg-[#6c5ce7] text-white' : 'text-[#8c8c9a] hover:text-white'}`}>Pencils</button>
                  <button onClick={() => { setActiveBrushCategory('imported'); if (importedBrushes.length > 0) setBrushTexture(`/imported_assets/${importedBrushes[0].filename}`); }} className={`flex-1 py-1 rounded ${activeBrushCategory === 'imported' ? 'bg-[#6c5ce7] text-white' : 'text-[#8c8c9a] hover:text-white'}`}>Stamps</button>
                </div>
              )}

              {/* Size */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                  <span>Brush Size</span>
                  <span>{brushSize}px</span>
                </div>
                <input type="range" min="1" max="200" value={brushSize} onChange={e => setBrushSize(parseInt(e.target.value))} className="w-full accent-[#6c5ce7]" />
              </div>

              {/* Stabilizer */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                  <span>Stabilization (Smoothing)</span>
                  <span>{stabilization}</span>
                </div>
                <input type="range" min="0" max="20" value={stabilization} onChange={e => setStabilization(parseInt(e.target.value))} className="w-full accent-[#6c5ce7]" />
              </div>

              {/* Opacity */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                  <span>Opacity</span>
                  <span>{Math.round(brushOpacity * 100)}%</span>
                </div>
                <input type="range" min="0" max="100" value={brushOpacity * 100} onChange={e => setBrushOpacity(parseInt(e.target.value) / 100)} className="w-full accent-[#6c5ce7]" />
              </div>

              {/* Spacing */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                  <span>Stroke Spacing</span>
                  <span>{brushSpacing}%</span>
                </div>
                <input type="range" min="2" max="150" value={brushSpacing} onChange={e => setBrushSpacing(parseInt(e.target.value))} className="w-full accent-[#6c5ce7]" />
              </div>

              {activeTool === 'brush' && (
                <>
                  {/* Symmetrical Ruler */}
                  <div className="flex flex-col space-y-1">
                    <label className="text-xs font-medium text-[#a3a3b2]">Symmetrical Ruler</label>
                    <select value={symmetryWays} onChange={e => setSymmetryWays(parseInt(e.target.value))} className="bg-[#121215] border border-[#2a2a32] text-xs rounded p-2 focus:outline-none focus:border-[#6c5ce7] font-medium font-Outfit">
                      <option value="1">Off</option>
                      <option value="2">2-Way Mirror</option>
                      <option value="4">4-Way Mandala</option>
                      <option value="8">8-Way Radial</option>
                    </select>
                  </div>

                  {/* Spray Mode */}
                  <div className="flex items-center justify-between py-1 bg-[#121215] p-2 rounded border border-[#202026]">
                    <label className="text-xs font-bold text-[#a3a3b2] flex items-center cursor-pointer select-none">
                      <input type="checkbox" checked={isSprayMode} onChange={e => setIsSprayMode(e.target.checked)} className="mr-2 accent-[#6c5ce7]" />
                      Spray / Scattering Mode
                    </label>
                  </div>

                  {isSprayMode && (
                    <div className="flex flex-col space-y-2 bg-[#0e0e11] p-2 rounded border border-[#1e1e24] -mt-2">
                      <div className="flex justify-between text-[10px] text-[#8c8c9a] font-medium">
                        <span>Spray Density</span>
                        <span>{sprayDensity}</span>
                      </div>
                      <input type="range" min="2" max="30" value={sprayDensity} onChange={e => setSprayDensity(parseInt(e.target.value))} className="w-full accent-[#6c5ce7]" />
                    </div>
                  )}

                  {/* Preset Selector */}
                  {activeBrushCategory === 'imported' && (
                    <div className="flex flex-col space-y-1">
                      <label className="text-xs font-medium text-[#a3a3b2]">Imported Materials</label>
                      <select value={brushTexture} onChange={e => setBrushTexture(e.target.value)} className="bg-[#121215] border border-[#2a2a32] text-xs rounded p-2 focus:outline-none focus:border-[#6c5ce7] font-medium font-Outfit">
                        {importedBrushes.map(t => (
                          <option key={t.filename} value={`/imported_assets/${t.filename}`}>{t.name}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {activeBrushCategory === 'pencil' && (
                    <div className="flex flex-col space-y-1">
                      <label className="text-xs font-medium text-[#a3a3b2]">Pencil Texture</label>
                      <select value={brushTexture} onChange={e => setBrushTexture(e.target.value)} className="bg-[#121215] border border-[#2a2a32] text-xs rounded p-2 focus:outline-none focus:border-[#6c5ce7] font-medium font-Outfit">
                        {standardTextures.filter(t => t.path !== '').map(t => (
                          <option key={t.name} value={t.path}>{t.name}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {activeBrushCategory === 'pen' && (
                    <div className="flex flex-col space-y-1">
                      <label className="text-xs font-medium text-[#a3a3b2]">Pen Stamp Tip</label>
                      <select value={brushTexture} onChange={e => setBrushTexture(e.target.value)} className="bg-[#121215] border border-[#2a2a32] text-xs rounded p-2 focus:outline-none focus:border-[#6c5ce7] font-medium font-Outfit">
                        <option value="">Solid Circle</option>
                      </select>
                    </div>
                  )}

                  {/* Brush Composition Blend Mode */}
                  <div className="flex flex-col space-y-1">
                    <label className="text-xs font-medium text-[#a3a3b2]">Composition Blend</label>
                    <select value={brushBlendMode} onChange={e => setBrushBlendMode(e.target.value as GlobalCompositeOperation)} className="bg-[#121215] border border-[#2a2a32] text-xs rounded p-2 focus:outline-none focus:border-[#6c5ce7] font-medium font-Outfit">
                      <option value="source-over">Normal Paint</option>
                      <option value="multiply">Multiply</option>
                      <option value="screen">Screen</option>
                      <option value="overlay">Overlay</option>
                    </select>
                  </div>

                  {/* Pressure curve exponent */}
                  <div className="flex flex-col space-y-1">
                    <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                      <span>Pressure Exponent</span>
                      <span>{brushExponent.toFixed(2)}</span>
                    </div>
                    <input type="range" min="10" max="300" value={brushExponent * 100} onChange={e => setBrushExponent(parseInt(e.target.value) / 100)} className="w-full accent-[#6c5ce7]" />
                  </div>
                </>
              )}

              {/* Hardness */}
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                  <span>Hardness</span>
                  <span>{Math.round(brushHardness * 100)}%</span>
                </div>
                <input type="range" min="0" max="100" value={brushHardness * 100} onChange={e => setBrushHardness(parseInt(e.target.value) / 100)} className="w-full accent-[#6c5ce7]" />
              </div>
            </div>
          )}

          {(activeTool === 'select' || activeTool === 'lasso') && (
            <div className="flex flex-col space-y-4">
              <h3 className="text-xs font-extrabold tracking-wider text-[#a29bfe] uppercase">{activeTool === 'lasso' ? 'Lasso Selection' : 'Rectangle Selection'}</h3>
              <p className="text-xs text-[#8c8c9a]">{activeTool === 'lasso' ? 'Draw freehand paths on the canvas to mask complex boundaries.' : 'Drag on the canvas to draw a selection mask.'}</p>
              {hasSelection && (
                <button onClick={() => { setHasSelection(false); setSelectionRect(null); setSelectionPoints([]); }} className="w-full py-2 bg-[#5a1818] border border-[#772222] hover:bg-[#772222] rounded transition text-xs font-bold shadow-md">Deselect (Ctrl+D)</button>
              )}
            </div>
          )}

          {activeTool === 'transform' && transformState.isActive && (
            <div className="flex flex-col space-y-4 font-Outfit">
              <h3 className="text-xs font-extrabold tracking-wider text-[#ff4757] uppercase">Transform</h3>
              
              <div className="flex space-x-2">
                <button onClick={() => setTransformState({ ...transformState, flipH: !transformState.flipH })} className={`flex-1 py-1.5 rounded text-xs font-bold ${transformState.flipH ? 'bg-[#ff4757] text-white' : 'bg-[#1e1e24] text-[#8c8c9a] hover:bg-[#2a2a32]'}`}>
                  Flip H
                </button>
                <button onClick={() => setTransformState({ ...transformState, flipV: !transformState.flipV })} className={`flex-1 py-1.5 rounded text-xs font-bold ${transformState.flipV ? 'bg-[#ff4757] text-white' : 'bg-[#1e1e24] text-[#8c8c9a] hover:bg-[#2a2a32]'}`}>
                  Flip V
                </button>
              </div>

              <div className="flex space-x-2">
                <button onClick={commitTransform} className="flex-1 bg-[#6c5ce7] hover:bg-[#5a4bcf] text-white py-1.5 rounded text-xs font-bold">
                  ✓ Commit (Enter)
                </button>
                <button onClick={cancelTransform} className="flex-1 bg-[#2a2a32] hover:bg-[#3a3a42] text-[#8c8c9a] py-1.5 rounded text-xs font-bold">
                  ✕ Cancel (Esc)
                </button>
              </div>
            </div>
          )}

          {activeTool === 'fill' && (
            <div className="flex flex-col space-y-4">
              <h3 className="text-xs font-extrabold tracking-wider text-[#a29bfe] uppercase">Bucket Fill Tool</h3>
              <p className="text-xs text-[#8c8c9a]">Click on any bounded region to flood fill it with your primary palette color. Includes tolerance boundaries.</p>
            </div>
          )}

          {activeTool === 'panel' && (
            <div className="flex flex-col space-y-4">
              <h3 className="text-xs font-extrabold tracking-wider text-[#a29bfe] uppercase">Comic Layout Panels</h3>
              <div className="flex flex-col space-y-1">
                <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                  <span>Panel Gutter Width</span>
                  <span>{gutterSize}px</span>
                </div>
                <input type="range" min="4" max="48" value={gutterSize} onChange={e => setGutterSize(parseInt(e.target.value))} className="w-full accent-[#6c5ce7]" />
              </div>
              <button onClick={() => setPanels([{ id: 'root', x: 50, y: 50, w: 1100, h: 1100 }])} className="w-full py-2 bg-[#1d1d24] border border-[#2e2e36] hover:bg-[#2e2e36] rounded transition text-xs font-bold font-Outfit">Reset Frames</button>
            </div>
          )}

          {activeTool === 'bubble' && (
            <div className="flex flex-col space-y-4">
              <h3 className="text-xs font-extrabold tracking-wider text-[#a29bfe] uppercase">Speech Dialog Bubbles</h3>
              <div className="flex flex-col space-y-1">
                <label className="text-xs font-medium text-[#a3a3b2]">Balloon Frame Style</label>
                <select value={bubbleShape} onChange={e => setBubbleShape(e.target.value as 'ellipse' | 'rect')} className="bg-[#121215] border border-[#2a2a32] text-xs rounded p-2 focus:outline-none focus:border-[#6c5ce7] font-medium font-Outfit">
                  <option value="ellipse">Ellipse Balloon</option>
                  <option value="rect">Rectangle Balloon</option>
                </select>
              </div>

              {/* Font Size Selector */}
              {activeBubbleId && (
                <div className="flex flex-col space-y-1">
                  <div className="flex justify-between text-xs font-medium text-[#a3a3b2]">
                    <span>Font Size</span>
                    <span>{bubbles.find(b => b.id === activeBubbleId)?.fontSize || 18}px</span>
                  </div>
                  <input 
                    type="range" 
                    min="10" 
                    max="60" 
                    value={bubbles.find(b => b.id === activeBubbleId)?.fontSize || 18} 
                    onChange={e => {
                      const sz = parseInt(e.target.value);
                      setBubbles(bubbles.map(b => b.id === activeBubbleId ? { ...b, fontSize: sz } : b));
                    }} 
                    className="w-full accent-[#6c5ce7]" 
                  />
                </div>
              )}
            </div>
          )}

          {/* Layout & View */}
          <div className="pt-4 border-t border-[#2a2a35] flex flex-col space-y-3">
            <h3 className="text-[11px] font-bold text-[#8c8c9a] uppercase">Layout & View</h3>
            
            <div className="flex flex-col space-y-2 text-xs text-[#a3a3b2] font-medium">
              <label className="flex items-center space-x-2 cursor-pointer hover:text-white transition">
                <input type="checkbox" checked={showRulers} onChange={e => setShowRulers(e.target.checked)} className="accent-[#6c5ce7]" />
                <span>Show Rulers</span>
              </label>
              
              <div className="flex items-center justify-between">
                <label className="flex items-center space-x-2 cursor-pointer hover:text-white transition">
                  <input type="checkbox" checked={showGrid} onChange={e => setShowGrid(e.target.checked)} className="accent-[#6c5ce7]" />
                  <span>Grid</span>
                </label>
                {showGrid && (
                  <input type="number" value={gridSize} onChange={e => setGridSize(Math.max(4, parseInt(e.target.value) || 64))} className="w-14 bg-[#121215] border border-[#2a2a32] text-center rounded focus:outline-none focus:border-[#6c5ce7]" />
                )}
              </div>
              
              <label className="flex items-center space-x-2 cursor-pointer hover:text-white transition">
                <input type="checkbox" checked={snapToGrid} onChange={e => setSnapToGrid(e.target.checked)} className="accent-[#6c5ce7]" />
                <span>Snap to Grid</span>
              </label>

              <label className="flex items-center space-x-2 cursor-pointer hover:text-white transition">
                <input type="checkbox" checked={showGuides} onChange={e => setShowGuides(e.target.checked)} className="accent-[#6c5ce7]" />
                <span>Show Guides</span>
              </label>
              
              <label className="flex items-center space-x-2 cursor-pointer hover:text-white transition">
                <input type="checkbox" checked={snapToGuides} onChange={e => setSnapToGuides(e.target.checked)} className="accent-[#6c5ce7]" />
                <span>Snap to Guides</span>
              </label>
              
              <button onClick={() => setGuides([])} className="mt-1 text-left text-[10px] text-[#ff4757] hover:underline uppercase tracking-wider font-bold">Clear All Guides</button>
            </div>
          </div>

          {/* Viewport controls */}
          <div className="pt-4 border-t border-[#2a2a35] flex flex-col space-y-3">
            <h3 className="text-[11px] font-bold text-[#8c8c9a] uppercase">Canvas View Control</h3>
            <div className="flex flex-col space-y-1">
              <div className="flex justify-between text-xs text-[#a3a3b2]">
                <span>Angle Rotation</span>
                <span>{Math.round(rotation)}°</span>
              </div>
              <input type="range" min="-180" max="180" value={rotation} onChange={e => setRotation(parseInt(e.target.value))} className="w-full accent-[#6c5ce7]" />
            </div>
          </div>
        </div>

        {/* Viewport Area */}
        <div 
          ref={viewportRef} 
          onWheel={handleWheel}
          onPointerMove={isDraggingGuide ? handlePointerMove as any : undefined}
          onPointerUp={isDraggingGuide ? handlePointerUp as any : undefined}
          className="flex-1 h-full overflow-hidden relative canvas-checkerboard cursor-crosshair"
        >

          {showRulers && (
            <>
              <canvas
                ref={topRulerRef}
                height={20}
                className="absolute top-0 left-0 w-full z-10 cursor-ns-resize opacity-80 hover:opacity-100"
                onPointerDown={() => handleRulerPointerDown('y')}
              />
              <canvas
                ref={leftRulerRef}
                width={20}
                className="absolute top-0 left-0 h-full z-10 cursor-ew-resize opacity-80 hover:opacity-100"
                onPointerDown={() => handleRulerPointerDown('x')}
              />
            </>
          )}

          <canvas
            ref={mainCanvasRef}
            width={canvasWidth}
            height={canvasHeight}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            style={{
              position: 'absolute',
              transform: `translate(${panX}px, ${panY}px) scale(${scale}) rotate(${rotation}deg)`,
              transformOrigin: 'top left',
              boxShadow: '0 15px 40px rgba(0,0,0,0.65)',
              transition: isPanning || isRotating ? 'none' : 'transform 0.05s ease-out'
            }}
          />

          {/* Hover brush outline cursor circle */}
          {cursorPos && (activeTool === 'brush' || activeTool === 'eraser') && (
            <div
              style={{
                position: 'absolute',
                pointerEvents: 'none',
                width: `${brushSize * scale}px`,
                height: `${brushSize * scale}px`,
                left: `${panX + (cursorPos.x * Math.cos(rotation * Math.PI / 180) - cursorPos.y * Math.sin(rotation * Math.PI / 180)) * scale - (brushSize * scale)/2}px`,
                top: `${panY + (cursorPos.x * Math.sin(rotation * Math.PI / 180) + cursorPos.y * Math.cos(rotation * Math.PI / 180)) * scale - (brushSize * scale)/2}px`,
                border: '1px solid rgba(108, 92, 231, 0.75)',
                borderRadius: '50%',
                boxShadow: '0 0 4px rgba(255,255,255,0.5)',
                transform: `rotate(${rotation}deg)`
              }}
            />
          )}

          {/* Floating Speech bubble editor */}
          {activeBubbleId && bubbles.find(b => b.id === activeBubbleId) && (() => {
            const activeB = bubbles.find(b => b.id === activeBubbleId)!;
            const rad = rotation * Math.PI / 180;
            const rx = (activeB.x * Math.cos(rad) - activeB.y * Math.sin(rad)) * scale + panX;
            const ry = (activeB.x * Math.sin(rad) + activeB.y * Math.cos(rad)) * scale + panY;

          

  return (
              <textarea
                value={activeB.text}
                onChange={e => setBubbles(bubbles.map(b => b.id === activeBubbleId ? { ...b, text: e.target.value } : b))}
                onClick={e => e.stopPropagation()}
                className="absolute bg-white text-black border-2 border-[#6c5ce7] rounded text-center focus:outline-none p-1 font-semibold shadow-2xl resize-none font-Outfit"
                style={{
                  left: `${rx - 75}px`,
                  top: `${ry - 25}px`,
                  width: '150px',
                  height: '50px',
                  fontSize: `${Math.max(12, (activeB.fontSize || 18) * scale)}px`,
                  transform: `rotate(${rotation}deg)`,
                  transformOrigin: 'center center',
                  zIndex: 40
                }}
                autoFocus
              />
            );
          })()}
        </div>

        {/* Right Sidebar */}
        <div className="absolute right-6 top-6 bottom-6 w-80 panel z-10 shadow-xl flex flex-col p-5 space-y-4 overflow-y-auto overflow-x-hidden">
          
          {/* Navigator */}
          <div className="flex flex-col bg-[#121215] border border-[#202026] rounded-lg p-2 items-center">
            <h4 className="text-[10px] font-bold text-[#8c8c9a] uppercase mb-1.5 self-start">Navigator</h4>
            <div className="w-full h-32 canvas-checkerboard relative overflow-hidden flex items-center justify-center border border-[#25252b]">
              <div 
                style={{
                  width: '80px',
                  height: '80px',
                  backgroundColor: '#ffffff',
                  border: '1px solid #000000',
                  transform: `rotate(${rotation}deg)`,
                  boxShadow: '0 2px 8px rgba(0,0,0,0.15)'
                }}
              />
            </div>
            <div className="flex justify-between w-full mt-2 text-[10px] text-[#8c8c9a] font-medium">
              <span>Zoom: {Math.round(scale * 100)}%</span>
              <span>Angle: {Math.round(rotation)}°</span>
            </div>
          </div>

          {/* Color Wheel & Synced Inputs Overhaul Panel (Photoshop / Clip Studio Paint style) */}
          <div className="bg-[#121215] border border-[#202026] rounded-lg p-3.5 flex flex-col space-y-3.5">
            <h4 className="text-[10px] font-bold text-[#8c8c9a] uppercase">Color Wheel (HSV)</h4>
            
            {/* Interactive HSV Color Wheel Canvas */}
            <div className="flex justify-center relative">
              <canvas
                ref={colorWheelCanvasRef}
                width={180}
                height={180}
                onMouseDown={handleColorWheelPointer}
                onMouseMove={handleColorWheelMove}
                onMouseUp={() => { isDraggingHue.current = false; isDraggingSV.current = false; }}
                onMouseLeave={() => { isDraggingHue.current = false; isDraggingSV.current = false; }}
                className="cursor-crosshair bg-transparent"
              />
            </div>

            {/* Hex and RGB Synced Numeric Inputs */}
            <div className="flex flex-col space-y-2 pt-1.5 border-t border-[#222228]">
              {/* Hex Input */}
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#a3a3b2] font-semibold">HEX</span>
                <input
                  type="text"
                  value={activeColorSlot === 'primary' ? primaryColor : secondaryColor}
                  onChange={e => {
                    const val = e.target.value;
                    if (val.startsWith('#') && val.length <= 7) {
                      if (activeColorSlot === 'primary') setPrimaryColor(val);
                      else setSecondaryColor(val);
                    }
                  }}
                  className="bg-[#0b0c10] border border-[#2d2d35] rounded px-2 py-0.5 text-right w-24 font-mono font-bold focus:outline-none focus:border-[#6c5ce7]"
                />
              </div>

              {/* RGB Inputs */}
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#a3a3b2] font-semibold">RGB</span>
                <div className="flex space-x-1.5">
                  <div className="flex flex-col items-center">
                    <input
                      type="number"
                      min="0"
                      max="255"
                      value={rgbR}
                      onChange={e => syncFromRgb(parseInt(e.target.value) || 0, rgbG, rgbB)}
                      className="bg-[#0b0c10] border border-[#2d2d35] rounded text-center w-12 py-0.5 font-mono focus:outline-none focus:border-[#6c5ce7]"
                    />
                    <span className="text-[9px] text-[#8c8c9a] mt-0.5">R</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input
                      type="number"
                      min="0"
                      max="255"
                      value={rgbG}
                      onChange={e => syncFromRgb(rgbR, parseInt(e.target.value) || 0, rgbB)}
                      className="bg-[#0b0c10] border border-[#2d2d35] rounded text-center w-12 py-0.5 font-mono focus:outline-none focus:border-[#6c5ce7]"
                    />
                    <span className="text-[9px] text-[#8c8c9a] mt-0.5">G</span>
                  </div>
                  <div className="flex flex-col items-center">
                    <input
                      type="number"
                      min="0"
                      max="255"
                      value={rgbB}
                      onChange={e => syncFromRgb(rgbR, rgbG, parseInt(e.target.value) || 0)}
                      className="bg-[#0b0c10] border border-[#2d2d35] rounded text-center w-12 py-0.5 font-mono focus:outline-none focus:border-[#6c5ce7]"
                    />
                    <span className="text-[9px] text-[#8c8c9a] mt-0.5">B</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Persistent Swatch Palette Manager */}
            <div className="flex flex-col space-y-2 pt-2 border-t border-[#222228]">
              <div className="flex justify-between items-center text-[10px] font-bold text-[#8c8c9a] uppercase">
                <select 
                  value={activePaletteIndex} 
                  onChange={e => setActivePaletteIndex(parseInt(e.target.value))}
                  className="bg-transparent border-0 font-bold focus:outline-none max-w-[120px] truncate text-[#a29bfe]"
                >
                  {palettes.map((p, idx) => (
                    <option key={p.name} value={idx} className="bg-[#121214] text-white font-Outfit">{p.name}</option>
                  ))}
                </select>
                <div className="flex space-x-1.5">
                  <button onClick={createNewPalette} title="New Palette" className="hover:text-white px-1.5 py-0.5 bg-[#222228] rounded font-Outfit font-bold">+</button>
                  <button onClick={deleteActivePalette} title="Delete Palette" className="hover:text-white px-1.5 py-0.5 bg-[#5a1818] rounded font-Outfit font-bold">✕</button>
                </div>
              </div>

              {/* Swatch grid */}
              <div className="grid grid-cols-6 gap-1 max-h-[80px] overflow-y-auto pr-1">
                {palettes[activePaletteIndex].colors.map(c => (
                  <button
                    key={c}
                    onClick={() => {
                      if (activeColorSlot === 'primary') setPrimaryColor(c);
                      else setSecondaryColor(c);
                    }}
                    onContextMenu={e => {
                      e.preventDefault();
                      removeColorFromPalette(c);
                    }}
                    style={{ backgroundColor: c }}
                    className="h-6 rounded border border-[#2d2d35] hover:scale-105 transition"
                    title={`${c} (Right click to remove)`}
                  />
                ))}
                <button
                  onClick={addCurrentColorToPalette}
                  className="h-6 rounded border border-dashed border-[#2d2d35] hover:border-white transition flex items-center justify-center text-[#8c8c9a] font-bold text-xs"
                  title="Add current color to palette"
                >
                  +
                </button>
              </div>
            </div>
          </div>

          {/* Layers Stack */}
          <div className="flex flex-col flex-1 min-h-[30%]">
            <div className="flex justify-between items-center mb-2.5">
              <h3 className="text-xs font-extrabold tracking-wider text-[#a29bfe] uppercase">Layers</h3>
              <button onClick={addLayer} className="text-xs bg-[#6c5ce7] hover:bg-[#5b4bc4] px-2.5 py-1 rounded font-bold transition shadow font-Outfit">+ Add Layer</button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
              {renderLayerTree(null, 0)}
            </div>
          </div>

          {/* Speech Bubbles manager */}
          <div className="flex flex-col h-[20%] border-t border-[#222228] pt-3">
            <h3 className="text-xs font-extrabold tracking-wider text-[#a29bfe] uppercase mb-2 font-Outfit">Dialog Texts</h3>
            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {bubbles.map(b => (
                <div key={b.id} className={`flex items-center justify-between p-2 rounded bg-[#121215] border ${activeBubbleId === b.id ? 'border-[#6c5ce7]' : 'border-[#202026]'}`}>
                  <input
                    type="text"
                    value={b.text}
                    onChange={e => setBubbles(bubbles.map(x => x.id === b.id ? { ...x, text: e.target.value } : x))}
                    onClick={() => setActiveBubbleId(b.id)}
                    className="bg-transparent text-xs w-44 font-semibold focus:outline-none focus:border-b focus:border-[#6c5ce7] font-Outfit"
                  />
                  <button onClick={() => setBubbles(bubbles.filter(x => x.id !== b.id))} className="text-[10px] bg-[#5a1818] hover:bg-[#772222] px-2 py-1 rounded font-bold font-Outfit">✕</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      
      {/* 3. Footer Status Bar */}
      <footer className="flex items-center justify-between px-6 py-2 bg-[#121214] border-t border-[#222228] text-xs text-[#8c8c9a] z-20">
        <div className="flex items-center space-x-4">
          <span>Scale: {Math.round(scale * 100)}%</span>
          <div className="w-[1px] h-3 bg-[#2d2d34]" />
          <span>Rotation: {Math.round(rotation)}°</span>
          <div className="w-[1px] h-3 bg-[#2d2d34]" />
          {hasSelection && (
            <>
              <span className="text-[#a29bfe] font-bold">Active Selection Mask</span>
              <div className="w-[1px] h-3 bg-[#2d2d34]" />
            </>
          )}
          <span>Tool: <strong className="text-[#a29bfe] uppercase">{activeTool}</strong></span>
        </div>
        <span>Press <kbd className="px-1.5 py-0.5 bg-[#25252e] rounded text-[10px] text-white">Shift+Drag</kbd> to Pan. <kbd className="px-1.5 py-0.5 bg-[#25252e] rounded text-[10px] text-white font-medium">Alt+Shift+Drag</kbd> to Rotate. Press <kbd className="px-1.5 py-0.5 bg-[#25252e] rounded text-[10px] text-white font-medium">X</kbd> to Swap Active Colors.</span>
      </footer>

      {/* 4. Crash Recovery Modal */}
      {ShortcutsModalUI}
      {ExportModalUI}
      {showRecoveryModal && recoveryData && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 transition-opacity">
          <div className="bg-[#121215] border border-[#6c5ce7] rounded-xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <h3 className="text-lg font-bold text-transparent bg-clip-text bg-gradient-to-r from-[#6c5ce7] to-[#a29bfe] font-Outfit">Autosave Recovery Slot Found</h3>
            <p className="text-xs text-[#a3a3b2] font-Outfit leading-relaxed">
              Sloppainty found a newer automatic recovery backup containing unsaved changes. Would you like to restore your recovered work or discard it?
            </p>
            <div className="flex space-x-3 justify-end pt-2">
              <button 
                onClick={() => {
                  clearAutosaveInDB();
                  setShowRecoveryModal(false);
                }} 
                className="px-4 py-2 text-xs bg-[#222228] hover:bg-[#2d2d36] rounded-md font-bold transition font-Outfit"
              >
                Discard Backup
              </button>
              <button 
                onClick={() => {
                  if (recoveryData.pages) {
                    const loadedPages: Page[] = recoveryData.pages.map((pData: any) => {
                      const recLayers = pData.layers.map((l: any) => {
                        const canvas = document.createElement('canvas');
                        canvas.width = canvasWidth;
                        canvas.height = canvasHeight;
                        const ctx = canvas.getContext('2d')!;
                        ctx.lineCap = 'round';
                        ctx.lineJoin = 'round';
                        
                        const img = new Image();
                        img.src = l.dataUrl;
                        img.onload = () => {
                          ctx.drawImage(img, 0, 0);
                          compositeCanvas();
                        };
                        
                        return {
                          id: l.id,
                          name: l.name,
                          visible: l.visible,
                          opacity: l.opacity,
                          blendMode: l.blendMode,
                          isScreentone: l.isScreentone,
                          screentoneDensity: l.screentoneDensity,
                          screentoneAngle: l.screentoneAngle,
                          canvas,
                          ctx
                        };
                      });
                      
                      return {
                        id: pData.id,
                        name: pData.name,
                        layers: recLayers,
                        panels: pData.panels || [],
                        bubbles: pData.bubbles || [],
                        gutterSize: pData.gutterSize || 16,
                        thumbnailUrl: pData.thumbnailUrl || ''
                      };
                    });
                    
                    setPages(loadedPages);
                    if (loadedPages.length > 0) {
                      const targetPage = loadedPages.find(p => p.id === recoveryData.activePageId) || loadedPages[0];
                      setActivePageId(targetPage.id);
                      setLayers(targetPage.layers);
                      if (targetPage.layers.length > 0) setActiveLayerId(targetPage.layers[0].id);
                      setPanels(targetPage.panels);
                      setBubbles(targetPage.bubbles);
                      setGutterSize(targetPage.gutterSize);
                    }
                  } else if (recoveryData.layers) {
                    // Legacy recovery format
                    const recLayers = recoveryData.layers.map((l: any) => {
                      const canvas = document.createElement('canvas');
                      canvas.width = canvasWidth;
                      canvas.height = canvasHeight;
                      const ctx = canvas.getContext('2d')!;
                      ctx.lineCap = 'round';
                      ctx.lineJoin = 'round';
                      
                      const img = new Image();
                      img.src = l.dataUrl;
                      img.onload = () => {
                        ctx.drawImage(img, 0, 0);
                        compositeCanvas();
                      };
                      
                      return {
                        id: l.id,
                        name: l.name,
                        visible: l.visible,
                        opacity: l.opacity,
                        blendMode: l.blendMode,
                        isScreentone: l.isScreentone,
                        screentoneDensity: l.screentoneDensity,
                        screentoneAngle: l.screentoneAngle,
                        canvas,
                        ctx
                      };
                    });
                    setPages([{
                      id: Math.random().toString(36).substring(7),
                      name: 'Page 1',
                      layers: recLayers,
                      panels: recoveryData.panels || [],
                      bubbles: recoveryData.bubbles || [],
                      gutterSize: recoveryData.gutterSize || 16,
                      thumbnailUrl: ''
                    }]);
                    setLayers(recLayers);
                    if (recLayers.length > 0) setActiveLayerId(recLayers[0].id);
                    setPanels(recoveryData.panels || []);
                    setBubbles(recoveryData.bubbles || []);
                    setGutterSize(recoveryData.gutterSize || 16);
                  }
                  
                  setBubbleShape(recoveryData.bubbleShape || 'ellipse');
                  setPrimaryColor(recoveryData.brushColor || '#000000');
                  setSecondaryColor(recoveryData.secondaryColor || '#ffffff');
                  
                  clearAutosaveInDB();
                  setShowRecoveryModal(false);
                }} 
                className="px-4 py-2 text-xs bg-[#6c5ce7] hover:bg-[#5b4bc4] rounded-md font-bold transition shadow-lg font-Outfit"
              >
                Restore recovered work
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
