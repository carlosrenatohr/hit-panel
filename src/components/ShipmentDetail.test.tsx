import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import ShipmentDetail from './ShipmentDetail';
import { deletePackage, deleteTag, getPackageDetail, setPackageClient, setPackageWeight } from '../lib/insforge';
import { refreshCooldownUntil } from '../lib/refresh';
import { configApi } from '../lib/config';
import { billingApi } from '../lib/billing';
import type { PackageDetail } from '../lib/types';

// The untyped mockDetail fixture misses a few Pkg fields; build overrides from it
// with a typed cast so vi.mocked() strict typing stays happy in these tests.
function detailWith(patch: Record<string, unknown>): PackageDetail {
  return { ...mockDetail, pkg: { ...mockDetail.pkg, ...patch } } as unknown as PackageDetail;
}

const mockDetail = vi.hoisted(() => ({
  pkg: {
    id: '1',
    almacen_id: '910500',
    tracking_number: '1Z999AA10123456784',
    status: 'en_almacen',
    manual_status: null,
    effective_status: 'en_almacen',
    raw_status: 'In Warehouse',
    service_type: 'aereo',
    service_type_override: null,
    effective_service_type: 'aereo',
    weight_lb: 5.2,
    weight_override_lb: null,
    effective_weight_lb: 5.2,
    volume_cf: null,
    pieces: 2,
    dimensions: null,
    origin_office: 'Miami',
    dest_office: 'Managua',
    description: 'Electronics',
    remitente: 'Amazon',
    referencia_name: 'John Doe',
    casillero: 'C-123',
    declared_value: 150,
    photo_ref: null,
    received_at: '2026-08-01T10:00:00Z',
    last_event_at: '2026-08-03T14:30:00Z',
    scraped_at: '2026-08-04T08:00:00Z',
    manual_status_by: null,
    manual_status_note: null,
    manual_status_at: null,
    client_id: null,
    billing_clients: null,
    provider_id: 'prov-1',
    providers: { id: 'prov-1', code: 'everest', name: 'Everest' },
  },
  events: [
    {
      id: 'evt-1',
      occurred_at: '2026-08-03T14:30:00Z',
      office: 'Miami',
      description: 'Package received at warehouse',
      status: 'en_almacen',
      source: 'everest',
    },
  ],
  providerNotes: [],
  tags: [],
  notes: [],
}));

vi.mock('../lib/insforge', () => ({
  insforge: {},
  getPackageDetail: vi.fn().mockResolvedValue(mockDetail),
  setManualStatus: vi.fn().mockResolvedValue(undefined),
  addTag: vi.fn().mockResolvedValue(undefined),
  addNote: vi.fn().mockResolvedValue(undefined),
  deletePackage: vi.fn().mockResolvedValue(undefined),
  setPackageClient: vi.fn().mockResolvedValue(undefined),
  setPackageService: vi.fn().mockResolvedValue(undefined),
  setPackageWeight: vi.fn().mockResolvedValue(undefined),
  deleteTag: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/config', () => ({
  configApi: {
    info: vi.fn().mockResolvedValue({ slug: 'hit', name: 'HIT Cargo', ruc: null, address: null, phone: null, currency: 'USD', isScrapable: true }),
    features: vi.fn(),
    branding: vi.fn().mockResolvedValue({ agencies: [] }),
    paymentCatalogs: vi.fn().mockResolvedValue({ methods: [], banks: [] }),
    proxyPhotoUrl: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('./ui/ClientSearch', () => ({
  default: ({ value, onSelect }: { value?: string; onSelect: (c: { id: string; name: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'client-1', name: 'Test Client' })}>
      Mock ClientSearch: {value || '(vacío)'}
    </button>
  ),
}));

const refreshPackage = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true, provider: 'everest' }));

vi.mock('../lib/refresh', () => ({
  refreshPackage,
  refreshCooldownUntil: vi.fn().mockReturnValue(0),
}))

vi.mock('./billing/InvoiceForm', () => ({
  default: ({ prefill }: { prefill?: { clientId?: string; clientName?: string } }) => (
    <div>{`Mock InvoiceForm: ${prefill?.clientId ?? '(sin id)'} | ${prefill?.clientName ?? ''}`}</div>
  ),
}));

const pricingPreview = vi.hoisted(() => vi.fn())
vi.mock('../lib/billing', () => ({
  billingApi: { pricingPreview, getInvoice: vi.fn(), invoiceLinks: vi.fn().mockResolvedValue({ links: [] }) },
}))

const adminUser = { id: 'u-1', email: 'admin@hit-cargo.com', role: 'admin' as const, name: 'Admin', agency: 'hit' as const };

describe('ShipmentDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refreshPackage.mockReset().mockResolvedValue({ ok: true, provider: 'everest' });
    vi.mocked(refreshCooldownUntil).mockReset().mockReturnValue(0);
    vi.mocked(configApi.features).mockResolvedValue({ flexiblePricing: false });
  });

  it('renders package detail with guia', async () => {
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getAllByText('910500').length).toBeGreaterThan(0);
    });
  });

  it('shows loading spinner initially', () => {
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    expect(screen.getByText(/Cargando/)).toBeTruthy();
  });

  it('displays provider name', async () => {
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);

    await waitFor(() => {
      expect(screen.getAllByText('Everest').length).toBeGreaterThan(0);
    });
  });

  it('refreshes the package when admin clicks "Refrescar ahora"', async () => {
    const onChanged = vi.fn();
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} onChanged={onChanged} />);
    await waitFor(() => {
      expect(screen.getAllByText('910500').length).toBeGreaterThan(0);
    });

    await fireEvent.click(screen.getByText('Refrescar ahora'));

    await waitFor(() => {
      expect(refreshPackage).toHaveBeenCalledWith('910500');
      expect(onChanged).toHaveBeenCalled();
    });
  });

  it('shows the Spanish failure message from a rejected refresh as an alert', async () => {
    refreshPackage.mockResolvedValue({
      ok: false,
      message: 'La guía existe en Cargotrack pero pertenece a otro casillero o a una agencia que no sincroniza.',
    });
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByText('Refrescar ahora'));

    await waitFor(() => {
      expect(
        screen.getByText('La guía existe en Cargotrack pero pertenece a otro casillero o a una agencia que no sincroniza.'),
      ).toBeTruthy();
    });
  });

  it('disables the refresh button and shows a countdown while the cooldown is active', async () => {
    vi.mocked(refreshCooldownUntil).mockReturnValue(Date.now() + 90_000);
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    const btn = screen.getByRole('button', { name: /Refrescar en/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('hides the refresh button for non-admin roles', async () => {
    const staffUser = { ...adminUser, role: 'staff' as const };
    render(<ShipmentDetail guia="910500" user={staffUser} onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getAllByText('910500').length).toBeGreaterThan(0);
    });

    expect(screen.queryByText('Refrescar ahora')).toBeNull();
  });

  it('soft-deletes the package after showing the hard confirmation and closes the detail', async () => {
    const onClose = vi.fn();
    const onDeleted = vi.fn();
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={onClose} onDeleted={onDeleted} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: /eliminar paquete/i }));
    await waitFor(() => expect(screen.getByText(/no tiene vuelta atrás/i)).toBeInTheDocument());
    expect(screen.getByText('Eventos: 1')).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('dialog', { name: 'Eliminar paquete' })).getByRole('button', { name: 'Eliminar' }));
    await waitFor(() => expect(deletePackage).toHaveBeenCalledWith('910500'));
    expect(onDeleted).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the delete action for staff (is_writer) and hides it for viewers', async () => {
    const staffUser = { ...adminUser, role: 'staff' as const };
    const { unmount } = render(<ShipmentDetail guia="910500" user={staffUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: /eliminar paquete/i })).toBeTruthy();
    unmount();

    const viewerUser = { ...adminUser, role: 'viewer' as const };
    render(<ShipmentDetail guia="910500" user={viewerUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /eliminar paquete/i })).toBeNull();
  });

  it('assigns a billing client to the package', async () => {
    const onChanged = vi.fn();
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} onChanged={onChanged} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByText(/Mock ClientSearch/));

    await waitFor(() => {
      expect(setPackageClient).toHaveBeenCalledWith('910500', 'client-1');
      expect(onChanged).toHaveBeenCalled();
    });
  });

  it('shows the current service type and allows override', async () => {
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    // Current service type is displayed
    expect(screen.getByText(/Actual: Aéreo/)).toBeTruthy();

    // Override select is present
    const select = screen.getByDisplayValue('Base (Aéreo)');
    expect(select).toBeTruthy();
  });

  it('muestra el tipo de tarifa de cuota fija con su cobro por carga', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue(
      detailWith({ pricing_kind: 'fixed', customer_charge: 25, customer_unit: 'package' }),
    );
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(screen.getByText(/Cuota fija · \$25\.00 por carga/)).toBeTruthy();
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({}));
  });

  it('muestra "Por peso" en un paquete cobrado por libras', async () => {
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(screen.getAllByText('Por peso').length).toBeGreaterThan(0);
  });

  it('muestra el resumen de cobro con la tarifa por peso vigente', async () => {
    vi.mocked(configApi.features).mockResolvedValue({ flexiblePricing: true });
    pricingPreview.mockResolvedValue({
      cardName: 'Estándar', pricingKind: 'weight', customerCharge: 36.4, customerRate: 7,
      customerUnit: 'lb', currency: 'USD', quantity: 5.2, providerCost: 23.4, grossProfit: 13,
    });
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(await screen.findByText('Resumen de cobro')).toBeTruthy();
    expect(screen.getByText('Por peso · Estándar · $7.00/lb')).toBeTruthy();
    expect(screen.getByText('Costo interno')).toBeTruthy();
    expect(screen.getByText('Utilidad')).toBeTruthy();
    expect(pricingPreview).toHaveBeenCalledWith(
      expect.objectContaining({ pricingKind: 'weight', weightLb: 5.2, clientId: null }),
    );
  });

  it('shows "Sin definir" for a manual package with no service type yet', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({ service_type: null, service_type_override: null, effective_service_type: null }));
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(screen.getByText(/Actual: Sin definir/)).toBeTruthy();
    expect(screen.getByDisplayValue('Base (sin definir)')).toBeTruthy();
  });

  it('prefills the assigned client in the search box', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({ client_id: 'c1', billing_clients: { name: 'Ana Perez' } }));
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(screen.getByText('Mock ClientSearch: Ana Perez')).toBeTruthy();
  });

  it('keeps the client search empty when no client is assigned', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({}));
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(screen.getByText(/Mock ClientSearch: \(vacío\)/)).toBeTruthy();
  });

  it('prefills the invoice with the assigned client id + canonical name (rate authority)', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({
      client_id: 'c1',
      billing_clients: { name: 'Original Express' },
      referencia_name: 'HAZMAT ORIGINAL EXPRESS',
      effective_status: 'entregado',
      invoice_packages: [],
    }));
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole('button', { name: 'Factura' }));
    await waitFor(() => expect(screen.getByText('Mock InvoiceForm: c1 | Original Express')).toBeTruthy());
  });

  it('muestra "Ver factura" con el vínculo que devuelve el Worker (RLS bloquea el embed)', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({ effective_status: 'entregado', invoice_packages: [] }));
    vi.mocked(billingApi.invoiceLinks).mockResolvedValue({
      links: [{ packageId: '1', invoiceId: 'inv-13', status: 'PAID' }],
    });
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Ver factura' })).toBeTruthy());
    expect(billingApi.invoiceLinks).toHaveBeenCalledWith(['1']);
  });

  it('guarda el peso editado en Acciones con set_package_weight', async () => {
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    // El input se siembra con el valor del servidor (5.2 lb en el fixture) tras los effects.
    await waitFor(() => expect((screen.getByPlaceholderText('0.0') as HTMLInputElement).value).toBe('5.2'));
    const input = screen.getByPlaceholderText('0.0') as HTMLInputElement;
    fireEvent.input(input, { target: { value: '7.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar peso' }));

    await waitFor(() => expect(vi.mocked(setPackageWeight)).toHaveBeenCalledWith('910500', 7.5));
  });

  it('quita una etiqueta con su ✕ vía delete_package_tag', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue({
      ...mockDetail,
      tags: [{ id: 't1', package_id: '1', label: 'cliente', value: 'Ana', created_by: 'admin@hit-cargo.com', created_at: '2026-09-01T00:00:00Z' }],
    } as unknown as PackageDetail);
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Quitar etiqueta cliente' }));
    await waitFor(() => expect(vi.mocked(deleteTag)).toHaveBeenCalledWith('910500', 'cliente', 'Ana'));
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({}));
  });

  it('ordena los paneles y deja la Zona de riesgo como último', async () => {
    const { container } = render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    const heads = Array.from(container.querySelectorAll('h3, summary')).map((el) =>
      (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
    const order = ['Acciones', 'Detalles internos', 'Etiquetas y notas internas', 'Historial de eventos', 'Zona de riesgo'].map(
      (t) => {
        const i = heads.findIndex((h) => h.includes(t));
        expect(i, `falta el panel "${t}"`).toBeGreaterThan(-1);
        return i;
      },
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('rotula el estado manual en español y sin "override manual"', async () => {
    vi.mocked(getPackageDetail).mockResolvedValue(
      detailWith({ manual_status: 'entregado', manual_status_by: 'ana@hit-cargo.com', manual_status_at: '2026-09-01T00:00:00Z' }),
    );
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(screen.getByText(/Estado fijado manualmente/)).toBeTruthy();
    expect(screen.queryByText(/override manual/i)).toBeNull();
    vi.mocked(getPackageDetail).mockResolvedValue(detailWith({}));
  });

  it('falla cerrado: si la config no responde, no hay bloque de Cargotrack ni etiquetas scrapeadas', async () => {
    vi.mocked(configApi.info).mockRejectedValueOnce(new Error('sin red'));
    render(<ShipmentDetail guia="910500" user={adminUser} onClose={() => {}} />);
    await waitFor(() => expect(screen.getAllByText('910500').length).toBeGreaterThan(0));

    expect(screen.queryByText('Datos de Cargotrack')).toBeNull();
    expect(screen.queryByRole('button', { name: /Refrescar ahora/ })).toBeNull();
    expect(screen.queryByText('Actualizado')).toBeNull();
  });

});
