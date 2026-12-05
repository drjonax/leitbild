// The one loader of the OpenBridge every display needs, in the embed bundle
// only (D-03, T28; policy §5): the palettes' tokens (day, dusk, night by
// data-obc-theme on <html>), the font, and what a vignette's frame draws
// (Vignette.svelte: the Assistant's mark). Every other element and icon is
// imported bare by the file that draws it, so a display loads only the
// OpenBridge its sections draw: a flow drawing's symbols, tank and trend gauge
// (and with them chart.js) come only with a flow drawing (drawings.ts). A type
// or enum import beside a bare import never stands in for it.
import '@oicl/openbridge-webcomponents/dist/openbridge.css'
// Its font, the subset whose widths the composer reserves text by.
import './noto-sans.ts'
import '@oicl/openbridge-webcomponents/dist/icons/icon-ai.js'
import { beatOpenBridgeFlashing } from './flash-beat.ts'

// Alerts flash by one beat of the document, not an animation each (flash-beat.ts).
beatOpenBridgeFlashing()
