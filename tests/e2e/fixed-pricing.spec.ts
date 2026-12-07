import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const workerUrl = process.env.E2E_WORKER_URL ?? 'http://127.0.0.1:8787'
const insforgeUrl = process.env.E2E_INSFORGE_URL
const insforgeAnonKey = process.env.E2E_INSFORGE_ANON_KEY

type CreatedRecords = {
  clientId?: string
  packageGuia?: string
  invoiceId?: string
  token?: string
}

function listenForTestRecords(page: Page, records: CreatedRecords) {
  page.on('request', (request) => {
    const authorization = request.headers()['authorization']
    if (authorization?.startsWith('Bearer ')) records.token = authorization.slice(7)
  })

  page.on('response', async (response) => {
    if (!response.ok()) return
    const url = new URL(response.url())
    const method = response.request().method()
    try {
      const body = await response.json()
      const data = body?.data ?? body
      if (method === 'POST' && url.pathname === '/api/customer/clients' && data?.id) {
        records.clientId = data.id
      }
      if (method === 'POST' && url.pathname === '/api/billing/invoices' && data?.id) {
        records.invoiceId = data.id
      }
    } catch {
      // Non-JSON responses and read requests are not test records.
    }
  })
}

async function cleanup(page: Page, records: CreatedRecords) {
  if (!records.token) return
  const headers = { Authorization: `Bearer ${records.token}` }

  if (records.invoiceId) {
    const response = await page.request.post(`${workerUrl}/api/billing/invoices/${records.invoiceId}/archive`, {
      headers,
      data: { reason: 'E2E cleanup' },
      timeout: 20_000,
    })
    expect(response.ok(), 'E2E invoice archive cleanup').toBeTruthy()
  }

  if (records.packageGuia && insforgeUrl && insforgeAnonKey) {
    const response = await page.request.post(`${insforgeUrl}/rest/v1/rpc/delete_package`, {
      headers: { ...headers, apikey: insforgeAnonKey },
      data: { p_guia: records.packageGuia, p_reason: 'E2E cleanup' },
      timeout: 20_000,
    })
    expect(response.ok(), 'E2E package soft-delete cleanup').toBeTruthy()
  }

  if (records.clientId) {
    const response = await page.request.delete(`${workerUrl}/api/customer/clients/${records.clientId}`, {
      headers,
      data: { reason: 'E2E cleanup' },
      timeout: 20_000,
    })
    expect(response.ok(), 'E2E client archive cleanup').toBeTruthy()
  }
}

test('fixed-service client package is invoiced from its snapshot and accepts a payment', async ({ page }) => {
  test.setTimeout(180_000)
  const email = process.env.E2E_ADMIN_EMAIL
  const password = process.env.E2E_ADMIN_PASSWORD
  test.skip(
    !email || !password || !insforgeUrl || !insforgeAnonKey || process.env.E2E_ALLOW_WRITES !== '1',
    'Set the Suite credentials, InsForge cleanup values, and E2E_ALLOW_WRITES=1 to enable database writes.',
  )
  expect(new URL(workerUrl).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/)

  const records: CreatedRecords = {}
  listenForTestRecords(page, records)

  try {
    await page.goto('/')
    await page.getByLabel('Correo').fill(email!)
    await page.getByRole('textbox', { name: /Contraseña/ }).fill(password!)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page.getByRole('button', { name: 'Salir' }).first()).toBeVisible()
    expect(records.token).toBeTruthy()
    const agencyResponse = await page.request.get(`${workerUrl}/api/config/info`, {
      headers: { Authorization: `Bearer ${records.token}` },
    })
    expect(agencyResponse.ok()).toBeTruthy()
    const agencyEnvelope = await agencyResponse.json()
    expect(agencyEnvelope.data?.slug).toBe('suite')
    const healthResponse = await page.request.get(`${workerUrl}/api/billing/health`, {
      headers: { Authorization: `Bearer ${records.token}` },
    })
    expect(healthResponse.ok()).toBeTruthy()
    const healthEnvelope = await healthResponse.json()
    expect(healthEnvelope.data?.user?.role).toBe('admin')

    const suffix = randomUUID().slice(0, 8)
    const clientName = `E2E cuota fija ${suffix}`
    const guide = `9${Date.now()}`

    await page.getByRole('button', { name: 'Clientes', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible()
    await page.getByRole('button', { name: 'Nuevo cliente' }).click()
    await page.getByLabel('Nombre', { exact: true }).fill(clientName)
    const clientCreated = page.waitForResponse((response) =>
      response.url().endsWith('/api/customer/clients') && response.request().method() === 'POST',
    )
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    const createConfirmation = page.getByRole('dialog', { name: 'Guardar cliente' })
    await expect(createConfirmation).toBeVisible()
    await createConfirmation.getByRole('button', { name: 'Guardar', exact: true }).click()
    const clientResponse = await clientCreated
    records.clientId = (await clientResponse.json()).data.id
    await expect(page.getByRole('row').filter({ hasText: clientName })).toBeVisible()

    const customerRow = page.getByRole('row').filter({ hasText: clientName })
    const initialAssignmentsLoaded = page.waitForResponse((response) =>
      response.url().includes('/rate-assignments') && response.request().method() === 'GET',
    )
    await customerRow.getByRole('button', { name: 'Editar cliente' }).click()
    await initialAssignmentsLoaded
    const fixedRate = page.getByLabel('Tarifa por defecto (servicio fijo)')
    await expect(fixedRate.locator('option').nth(1)).toBeAttached({ timeout: 15_000 })
    await fixedRate.selectOption({ index: 1 })
    const assignedRateCardId = await fixedRate.inputValue()
    await page.getByRole('button', { name: 'Guardar', exact: true }).click()
    const editConfirmation = page.getByRole('dialog', { name: 'Guardar cliente' })
    await expect(editConfirmation).toBeVisible()
    await editConfirmation.getByRole('button', { name: 'Guardar', exact: true }).click()
    const savedAssignmentsLoaded = page.waitForResponse((response) =>
      response.url().includes('/rate-assignments') && response.request().method() === 'GET',
    )
    await customerRow.getByRole('button', { name: 'Editar cliente' }).click()
    await savedAssignmentsLoaded
    await expect(page.getByLabel('Tarifa por defecto (servicio fijo)')).toHaveValue(assignedRateCardId)
    await page.getByRole('button', { name: 'Cancelar' }).click()

    await page.getByRole('button', { name: 'Paquetería', exact: true }).click()
    await page.getByRole('button', { name: 'Crear paquete' }).click()
    // Scope to the modal: the list behind it also has "Tipo de tarifa" (filter + sort).
    const createPackage = page.getByRole('dialog')
    await createPackage.getByLabel('Guía (almacén)').fill(guide)
    const clientSearch = createPackage.getByPlaceholder('Buscar cliente o escribir uno nuevo…')
    await clientSearch.fill(clientName)
    const clientOption = page.getByRole('option', { name: new RegExp(`E2E cuota fija ${suffix}`, 'i') })
    await clientOption.click()
    // Billing type first (Por peso / Cuota fija), then the air/sea service.
    await createPackage.getByLabel('Tipo de tarifa').selectOption('fixed')
    await createPackage.getByLabel('Tipo de servicio (obligatorio)').selectOption('aereo')
    await createPackage.getByLabel('Estado inicial (manual)').selectOption('en_destino')
    const serviceRate = createPackage.getByLabel('Tarifa de cuota fija')
    await serviceRate.selectOption(assignedRateCardId)
    await expect(page.getByText(/Cobro al cliente/)).toBeVisible()
    const chargeText = await page.getByText(/\$[\d,.]+ por guía/).innerText()
    const charge = Number(chargeText.replace('$', '').replace(' por guía', '').replaceAll(',', ''))
    expect(charge).toBeGreaterThan(0)
    const packageCreated = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/rest/v1/rpc/create_package') &&
      response.request().method() === 'POST',
    )
    await createPackage.getByRole('button', { name: 'Crear', exact: true }).click()
    const packageResponse = await packageCreated
    expect(packageResponse.ok(), 'Fixed package creation response').toBeTruthy()
    records.packageGuia = guide
    await expect(page.getByRole('heading', { name: 'Crear paquete manual' })).not.toBeVisible()

    await page.getByRole('button', { name: 'Facturación', exact: true }).click()
    await page.getByRole('button', { name: 'Nueva factura' }).click()
    const invoiceClient = page.getByPlaceholder('Nombre del cliente')
    await invoiceClient.fill(clientName)
    await page.getByRole('option', { name: new RegExp(`E2E cuota fija ${suffix}`, 'i') }).click()
    const packageChoice = page.getByRole('button').filter({ hasText: guide })
    await expect(packageChoice).toContainText(/Cuota fija/)
    await packageChoice.click()
    const invoiceCreated = page.waitForResponse((response) =>
      response.url().endsWith('/api/billing/invoices') && response.request().method() === 'POST',
    )
    const createInvoice = page.getByRole('button', { name: 'Crear factura', exact: true })
    await createInvoice.first().click()
    await createInvoice.last().click()
    const invoiceResponse = await invoiceCreated
    records.invoiceId = (await invoiceResponse.json()).data.id
    await expect(page.getByText(/Factura #\d+/)).toBeVisible()
    await expect(page.getByText(/Aéreo · cuota fija/)).toBeVisible()

    const closeInvoice = page.getByRole('button', { name: 'Cerrar factura', exact: true })
    await closeInvoice.first().click()
    await closeInvoice.last().click()
    await expect(page.getByText('Registrar pago')).toBeVisible()
    await page.getByLabel('Monto (USD)').fill('0.01')
    const pay = page.getByRole('button', { name: 'Registrar pago', exact: true })
    await pay.first().click()
    if (await pay.count() > 1) await pay.last().click()
    await expect(page.getByText('Pagado', { exact: true }).locator('..')).toContainText('$0.01')
    await expect(page.getByText('Saldo', { exact: true }).last().locator('..')).not.toContainText('$0.00')
  } finally {
    await cleanup(page, records)
  }
})
