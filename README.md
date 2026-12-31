# Soundboard (PWA)

Una **Progressive Web App (PWA)** sencilla, rápida y **100% offline** para crear soundboards personalizados con tus propios sonidos, sin dependencias externas ni backend.

## Características

- **Múltiples soundboards**: crea, edita, cambia el número de columnas (2, 3 o 4 en móvil) y elimina soundboards.
- **Reproducción de baja latencia**: motor basado en **Web Audio API** (con fallback automático a `HTMLAudioElement`), caché de buffers decodificados e indicador de progreso en cada botón.
- **Control de reproducción**:
  - Volumen maestro en tiempo real y volumen individual por sonido (0%–150%).
  - Modo **Un sonido** (corta el anterior) o **Superponer**.
  - Acción al tocar un sonido activo: **Detener** o **Reiniciar**.
  - Botón **Detener todo** y opción de **bucle** por sonido.
- **Gestión de sonidos**:
  - Sube uno o varios archivos de audio (MP3, WAV, OGG, M4A, WebM, FLAC…).
  - Arrastra y suelta archivos de audio directamente sobre la cuadrícula.
  - Graba sonidos desde el micrófono con previsualización antes de guardar.
  - Búsqueda instantánea tolerante a tildes y mayúsculas.
  - Ordenación: Nombre (A–Z / Z–A), Más recientes, Más antiguos y **Orden personalizado** (arrastrar o mover con flechas).
  - Pulsación larga (móvil) o clic derecho (escritorio) para editar nombre, volumen, bucle, color de acento, reemplazar audio, compartir, descargar o eliminar.
- **Copias de seguridad y compartir**:
  - Exporta e importa copias de seguridad en formato `.zip` estándar (con soporte UTF-8 para tildes y `ñ`).
  - Comparte un soundboard o sonido individual mediante Web Share API (o descarga automática como respaldo).
- **Offline-first e instalable**:
  - Todo se guarda localmente en **IndexedDB** (`ArrayBuffer`).
  - Service Worker con caché del app shell y `manifest.webmanifest` con iconos estándar y maskable.
  - Tema oscuro por defecto y tema claro opcional.

## Ejecutar en local

Requiere Node.js 18 o superior (no necesita `npm install`).

```bash
npm start
```

Abre `http://127.0.0.1:3000` en tu navegador. Desde Chrome/Edge/Safari podrás instalarla como aplicación.

## Ejecutar pruebas

```bash
npm test
```

## Despliegue

Es una aplicación completamente estática: sube los archivos del proyecto (`index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `js/`, `icons/`) a cualquier hosting estático con **HTTPS** (GitHub Pages, Netlify, Cloudflare Pages, Vercel, etc.) y funcionará sin configuración adicional.
"# soundboards" 
