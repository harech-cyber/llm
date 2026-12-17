# PROJECT BRIEF — stikers (ستيكرز)

## Overview
- **Project**: "stikers" (Arabic: ستيكرز), a zero-backend web app, one connected workspace: remove image backgrounds (AI + precise manual), build A4 sticker sheets with the tightest possible packing (minimum wasted paper), export print-ready PDF/PNG.
- **Usage**: No login, no server, everything stored locally on the user's device. Users cut printed stickers by hand with scissors; most use a phone.

## Stack & Dependencies
- **Stack**: Vite + React + TypeScript (strict) + Tailwind.
- **Allowed dependencies only**: `react`, `react-dom`, `zustand`, `idb`, `jszip`, `jspdf`.
- **Routing**: Hash routing (`#/welcome`, `#/studio`).
- **Hosting**: No hosting-specific files.
- **AI libraries**: `@imgly/background-removal`, `@huggingface/transformers`, `onnxruntime-web`, `@gradio/client` must NEVER be bundled or listed in `package.json`. Load them at runtime only when first needed with `const importModule = new Function('url','return import(url)');`.

## Core Rules
- All physical sizes stored in millimetres.
- Stickers may be rotated (including upside-down) to save paper, but are NEVER mirrored automatically.
- Heavy work goes in Web Workers.
- The app must never crash or show a blank screen (try/catch, error boundaries, friendly toasts).
- No `alert` / `confirm` / `prompt`.
- Use IndexedDB (via `idb`) for images and projects, never `localStorage`.

## Design
- Calm mobile-first "Pure Daylight & Frosted Alabaster" look.
- Canvas: `#F9FAFB` / `#F3F4F6`, white toolbars, frosted panels `rgba(255,255,255,.85)` with `backdrop-filter: blur(20px) saturate(160%)`, borders `#E5E7EB`, text `#111827`, accents teal `#0D9488` and slate `#1E293B`.
- No dark neon, no purple gradients.
- Touch targets at least 44px.
- Flat 2D vector logo; name and colors editable from one `BRAND_CONFIG` in `src/config.ts`.

## Languages
- Arabic (default, RTL, fonts Cairo/Tajawal), English, Portuguese (BR), French.
- Instant switch, saved in `localStorage`, full RTL mirroring.

## Working Rules
- Implement ONLY the phase asked for.
- Do not rewrite files that already work; edit only what is needed.
- Keep the app runnable after every phase.
- Keep replies short.
