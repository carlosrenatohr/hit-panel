# E2E — precios flexibles

La primera prueba recorre cliente con tarifa fija → paquete sin peso → factura
desde el snapshot → pago parcial. **Solo escribe en la agencia `suite`.**

## Preparación local

1. Instala el navegador requerido una sola vez: `pnpm exec playwright install chromium`.
2. En `hit-ever2`, prepara `.dev.vars` con los valores InsForge locales ya
   configurados y levanta el Worker: `pnpm dev --port 8787`.
3. En `hit-panel`, exporta `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD`,
   `E2E_INSFORGE_URL` y `E2E_INSFORGE_ANON_KEY` desde tu entorno local. No
   guardes estos valores en el repo ni los pongas en la línea de comandos.
4. Confirma que el usuario pertenece a `suite` y que la agencia tiene activado
   el piloto y al menos una tarjeta de servicio fijo.
5. Ejecuta con escritura habilitada explícitamente:

   ```sh
   E2E_ALLOW_WRITES=1 pnpm test:e2e
   ```

Playwright inicia el panel local en `localhost:4321`; la prueba rechaza un
Worker que no sea local y verifica el slug `suite` antes de crear registros.
No apunta al Worker desplegado.

La limpieza automática archiva la factura, aplica el borrado lógico del paquete
y archiva el cliente, solo para los IDs/guía capturados durante esa ejecución.
Los registros de factura, pagos y líneas pueden permanecer en la base; la
limpieza física completa queda como tarea futura del board.
