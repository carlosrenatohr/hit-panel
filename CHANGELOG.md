# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- **Fecha de la nueva factura**: el formulario prellenaba `issueDate` con
  `new Date().toISOString()`, que devuelve el día UTC. Después de las 18:00 en
  Nicaragua (UTC−6) el campo arrancaba con la fecha de mañana y esa fecha viajaba al
  Worker como valor explícito. Ahora usa el día local (`todayLocalISO()`); el default
  del Worker, además, resuelve el día en la zona de la agencia.
- **Buscador de clientes**: al elegir un cliente la lista se cerraba y volvía a abrir,
  porque el nombre seleccionado relanzaba la búsqueda debounced; la selección parecía no
  quedar firme. Ahora solo una consulta tecleada busca — la selección, el prellenado y el
  limpiado dejan la lista cerrada hasta que el staff vuelva a escribir.
- **Tarifa especial del cliente visible por defecto**: al elegir cliente, prellenar desde
  el paquete o editar un borrador, la tarjeta asignada al cliente aparece seleccionada en
  «Tarifa» y la vista previa usa esa tarifa. Antes el selector decía «(tarifa del cliente)»
  y el preview caía a la primera tarjeta de la agencia, aunque el Worker sí cobrara la
  tarifa del cliente. Al editar se conserva la tarjeta que fijó el precio de cada línea.
- **Tier de la tarjeta**: al aplicar la tarjeta del cliente la línea arranca con el tier de
  esa tarjeta; antes nacía en `REGULAR` y el selector «Tier» quedaba vacío cuando la
  tarjeta usaba otro nombre (p. ej. `VIP`).
- **Factura individual con la tarifa del cliente**: el detalle del paquete prellena la
  factura con el `clientId` y el nombre canónico del cliente asignado; el formulario
  envía el id y la vista previa usa su tarjeta de tarifa por defecto en vez del
  catálogo general.

## [0.5.0] — 2026-09-29

### Added
- **Módulo de paquetería (detalle)**: el peso se edita desde el panel (`setPackage_weight` → `set_package_weight`) y cada etiqueta lleva su ✕ para borrarla (`delete_package_tag`). El peso va directo a `weight_lb` —sin columna override: un refresh del proveedor puede pisarlo— y el cambio queda como nota en el paquete («Peso actualizado: X → Y lb») y en `audit_logs`.
- **Columna «Etiquetas»** en la tabla de Envíos, visible por defecto: hasta 3 chips + `+N`, y cada chip es un filtro con chip removible **Etiqueta** en la tarjeta de filtros. Las etiquetas de la página se piden por `package_id` (`getTagsForPackages`) para no duplicar filas con un join.

### Changed
- **Orden de los paneles del detalle**: Resumen → Acciones → Detalles internos → Etiquetas y notas internas → Historial → Notas del proveedor → **Zona de riesgo** (ahora panel propio y último, con «Eliminar paquete»).
- **Bloqueado el scraping de forma fallida-closed**: si `/api/config/info` no responde se asume `is_scrapable=false` — ni el bloque de Cargotrack («Datos de Cargotrack» / «Refrescar ahora») ni las etiquetas scrapeadas («Actualizado», «Cargotrack no devolvió peso») se muestran.
- Copy: se elimina «override manual» de la UI → **«Estado fijado manualmente»** / **(fijado manualmente)** y «Cambiar estado» a secas.
- Refetch al volver a la pestaña: **1 request en Paquetería en vez de 9** y sin parpadeo. El bus `dataVersion` ahora tiene dos niveles — `bumpData` (mutación → tabla **y** contadores) y `bumpList` (focus → solo el cuerpo), con `useCounterVersion()` para las tarjetas de ciclo de vida; además una ventana de frescura de 60 s evita el refetch si los datos se acaban de cargar.
- Refetch silencioso en todas las vistas suscriptas (`Shipments`, `Resumen`, `Clientes`, `Reportes`, `Facturación`): el nuevo `useFetchGate(key)` pinta el spinner solo cuando cambian filtros/página o cuando el usuario pulsa "Actualizar". Un refetch del bus conserva las filas y las tarjetas en pantalla y cambia los datos en silencio (stale-while-revalidate).

### Removed
- El lápiz naranja de «estado manual» en la columna Estado de la tabla y en la tarjeta móvil: la columna queda limpia y el detalle explica el estado fijado.

### Fixed
- El parpadeo al cambiar de ventana y volver: la tabla ya no se reemplaza por el spinner en un refetch de fondo, y las tarjetas del ciclo de vida ya no se reconsultan (8 requests por evento) salvo en una mutación o en "Actualizar".

## [0.4.14] — 2026-09-29

### Removed
- Manual-create modal: the amber cross-tenant `warning` banner is gone — `create_package` is now idempotent **per tenant** (ADR-013) and never warns or blocks across tenants; success always closes the modal (contract change with the Worker: the RPC response no longer carries `warning`).

### Added
- Refetch on tab focus / visibility change through the shared `dataVersion` bus (~5s throttle): returning to the panel while another window, device, or the ingester changed data refreshes every subscribed view without needing "Actualizar" or polling.

## [0.4.13] — 2026-09-28

### Fixed
- State refreshes instantly after every panel mutation (same session). Paquetería's lifecycle cards and counters update immediately when a manual package is created, a bulk invoice is created, a detail mutation lands, or the Actualizar button is used — instead of waiting for a filter change or a view remount.
- Cross-view data invalidation through a shared bus (`packages`/`clients`/`invoices`): Clientes KPIs, Facturación list + period summary, Excepciones, Resumen and Reportes refetch as soon as a related mutation happens anywhere in the panel.
- Race fix: every view fetches through a single cancellable effect, so a slower in-flight response can no longer overwrite a newer one (the table could revert to pre-action data when creating/editing while a search or refresh was in flight).
- Creating a manual package now clears the active filters and jumps to page 1, so the new package is immediately visible instead of hiding behind a stale status/period filter and looking like nothing happened.
- Clientes gains the Actualizar button the other views already had.

### Changed
- Replaced Shipments' `refreshToken` prop and App's `listReload` counter with the shared `dataVersion` bus — one mechanism, no prop drilling.

## [0.4.12] — 2026-09-26

### Fixed
- Paquetería global search: terms stopped matching after the accent-insensitive pattern introduced LIKE bracket classes (`[aá]`), which do NOT match in this cluster (same root cause as the customer autocomplete hotfix). Search now uses a plain accent-folded term (`foldAccents`) and resolves the billing client name to ids first (`client_id.in.(…)` in the `or()`, dot-notation — the equals form and embed filters inside `or()` both 400 on this PostgREST). Typing a client's name now also finds their packages.
- Removed the dead `toIlikePattern` helper.

### Changed
- Billing action icons (invoice rows: ver/editar/cerrar/anular/archivar; detail: WhatsApp/copiar link/imprimir/desenlazar; form close) now use the same `Tooltip` as the Customers action icons instead of the browser `title` attribute.

## [0.4.11] — 2026-09-26

### Added
- Mobile Paquetería: ONE primary status selector (icon + canonical status + count + chevron) replaces the quick-filter chips row and the header "Filtrar" button. Tapping it opens a FULL-SCREEN sheet ("Filtrar órdenes") that lists every canonical status with live counts; the selected status and its count render back on the main screen. "Listos para retiro" is now a compact star quick action that toggles the pickup filter in one tap.
- Billing: an "Archivar" action on every invoice row (any status, including VOID clean-up) soft-deletes the invoice through the worker (`POST /invoices/:id/archive`) after a confirmation dialog and reloads the list.
- Resumen: a "N clientes por revisar" card (Flag icon) in "Requiere acción" drills into Clientes with the Revisión tab applied (`?estado=review`).
- Manual package creation now requires weight and defaults pieces/date — no weight-less packages; search and filters match ignoring accents.

### Changed
- Compact mobile header (two rows on phones, no global overflow hacks) and denser shipment cards; zero horizontal overflow at 360/390/414/430px with desktop 1280 regression intact.
- `BottomSheet` supports a full-screen variant (used by the status selector); removed the dead `onOpen` prop from Overview/App; Overview reads the clients-to-review count non-fatally.

## [0.4.10] — 2026-09-26

### Added
- Resumen: a **Requiere acción** block puts exceptions to review (only when there are any) and packages ready for pickup above the KPIs, each card navigating to Paquetería with that status already applied.
- Status bars are clickable drilldowns and show their share of the range total; provider KPIs show their share of the provider total. Status percentages hide while the dashboard status filter is active, because `dashboard_stats` narrows `total` to `p_status` and every ratio would read 100% (same reasoning as Reports' Trend).
- Paquetería reads a **`?estado=`** query param — same seed pattern as `?cliente=`/`?unassigned=1` — applied once when the view mounts.
- Mobile Paquetería: compact status chip row with counts, a **Filtrar** bottom sheet ("Filtrar órdenes" + "Aplicar filtro") whose draft selection never disturbs transport, provider or period filters, a pickup-ready shortcut card and a status pill on each row. Desktop keeps the lifecycle cards unchanged.

### Changed
- "Pipeline por estado" is now "Estados de los paquetes", and the new controls speak Spanish (`Buscar`, `Filtrar`, `Aplicar filtro`).
- Added `BottomSheet`, `STATUS_SHORT` and `StatusChips` as the shared primitives behind the mobile filter flow; `docs/05-features-and-usage.md` documents the drilldown, the share percentages and the mobile filters.

## [0.4.9] — 2026-09-24

### Changed
- All action icons in the billing module got dynamic, informative aria-labels (same pattern as the customers module): WhatsApp/copy/print/close/desenlazar include the invoice number or package guia; invoice row actions (ver/editar/cerrar/anular) include the invoice number; form remove-line/remove-charge buttons include the row index.

## [0.4.8] — 2026-09-24

### Changed
- The Auditoría tab is hidden in Configuración while a richer, more useful view is designed (AuditTab stays wired for later).

## [0.4.7] — 2026-09-24

### Changed
- The tracking number shows without the redundant \`Tracking \` prefix in the invoice detail and the print template (matches the WhatsApp PDF).

## [0.4.6] — 2026-09-24

### Changed
- Package buttons now pop: \`Ver en GC\` and \`Track\` use the palette primary orange (same solid style as the app's Button), and \`Rastrear en Parcel\` uses Parcel's own gradient (\`to left, #2980b9, #2EB187\`).

## [0.4.5] — 2026-09-23

### Changed
- The invoice secondary line shows only the symbol+amount (\`C\$3,700.00\`) — no \`≈\`, no exchange rate.

## [0.4.4] — 2026-09-23

### Fixed
- The WhatsApp invoice link now carries a fresh \`?ts=\` cache-buster, so every share downloads a new PDF (no stale browser/WhatsApp copy) — the worker also sends \`Cache-Control: no-store\`.

## [0.4.3] — 2026-09-23

### Changed
- The invoice secondary line shows only the equivalent in the other currency (`≈ C$3,700.00`), without the exchange rate — on the printed invoice and the detail view.

## [0.4.2] — 2026-09-23

### Changed
- The WhatsApp invoice link now points to the new on-the-fly PDF endpoint (`/billing/r/:token/pdf`) so the recipient downloads the invoice as a PDF directly. The HTML preview link (share button / print) is unchanged.

## [0.4.1] — 2026-09-23

### Fixed
- Dates keep the exact calendar day everywhere: bare `YYYY-MM-DD` (HTML date inputs, invoice `issue_date`) is parsed as local midnight instead of UTC midnight, which fell a day behind in UTC− zones. `toLocalDate()` reused by `fmtDate` / `daysAgo` / invoice days badges.

### Added
- Client autocomplete searches from the first character; the "create client" option opens at 1 char too (Original Express flow).
- Invoice total is prominent in the working currency with a small secondary line for the other currency at the agency's exchange rate (USD ↔ córdobas), on the printed invoice, the detail view and the public receipt.
- "Enviar por WhatsApp" in the invoice detail: opens a `wa.me` deep link with a friendly message and the public receipt URL — targets the client's phone, falling back to the agency owner's number, normalized to digits (+505 for NI mobiles). Nothing new is generated or hosted.

## [0.2.1] — 2026-07-10

### Changed
- Login screen now shows the full HIT Cargo logo (web-optimized transparent asset) instead of the
  mark + text lockup.

## [0.2.0] — 2026-07-10

First tagged release of the HIT Cargo **internal team panel** — a private dashboard (Astro 6 +
Preact + InsForge) for the team to view, filter, correct and report on every shipment ingested by
the `hit-ever2` worker. It reads and writes InsForge directly with the signed-in user's JWT; RLS
decides what each role can see. It does not scrape Cargotrack or hold the worker's admin key.

### Added
- **Shipments dashboard.** Paginated list of all packages with per-row status, service, cargo and
  timing.
- **Search** by waybill (guía), carrier tracking number, recipient name and mailbox (casillero).
- **Filters** by provider, effective status, service (air/ocean) and received-date range (preset
  date-range picker).
- **Numeric pagination** (first/last + windowed page numbers) that stays compact as volume grows.
- **"Ready for pickup" default sort** — surfaces packages that have arrived in Nicaragua
  (`en_destino`) first and sinks delivered ones to the bottom, oldest Miami reception first as the
  tiebreaker (backed by a `status_rank` column in the worker's schema).
- **Miami reception date + days-in-pipeline counter** for packages not yet delivered, disambiguated
  from the "days since last event" staleness badge.
- **Configurable columns** — show/hide and drag-to-reorder, persisted per browser.
- **CSV export** of the current filtered view.
- **Shipment detail** drawer: 4-step pipeline, event history, provider notes, internal tags/notes,
  manual status override, recipient name + hazmat badge + origin flag, package photo modal, and
  deep links to the provider's own page and to Parcel by tracking number.
- **Reports** view: charts (status distribution, provider × status, service split, monthly intake),
  a summary table, PDF export and the same date-range/filter controls.
- **Mobile-responsive layout** — the shipments table collapses to cards on small screens; filters
  pack two-up; the detail drawer and modals are touch-friendly.
- **Staff auth** via InsForge (email/password), role-gated (`admin` / `staff`) through RLS.

### Notes
- Roadmap item documented but not built: an admin/superadmin "refresh now" button that proxies the
  worker's force-refresh endpoint through an InsForge Edge Function (the worker's admin secret must
  never reach the browser). See `docs/09-roadmap-and-scaling.md`.
