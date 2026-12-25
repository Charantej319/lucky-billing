import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  BatteryCharging,
  Building2,
  Check,
  DatabaseBackup,
  Download,
  Edit3,
  History,
  Package,
  Palette,
  Plus,
  Scooter,
  Search,
  ShieldCheck,
  Tag,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { formatGstBps, formatINR, todayISODate } from '../lib/money';
import { deleteCatalogImages, planImageCleanup, uploadCatalogImage } from '../lib/storage';
import {
  GST_RATE_OPTIONS,
  PRODUCT_CATEGORY_LABELS,
  type AuditLogEntry,
  type BatteryType,
  type Colour,
  type Company,
  type ModelVariant,
  type Product,
  type ProductCategory,
  type Profile,
  type UserCompany,
  type VehicleModel,
} from '../types/database';
import { MoneyInput } from '../components/MoneyInput';
import { BrandLogo } from '../components/BrandLogo';
import { CatalogImage } from '../components/CatalogImage';

type AdminTab =
  | 'models'
  | 'variants'
  | 'products'
  | 'batteries'
  | 'colours'
  | 'companies'
  | 'employees'
  | 'audit'
  | 'backup';

export function AdminPage() {
  const { isAdmin, refreshAccount } = useAuth();
  const [tab, setTab] = useState<AdminTab>('models');

  if (!isAdmin) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center text-red-800">
        <p className="font-bold">Admin access required.</p>
        <p className="mt-1 text-sm">Only the admin account can open settings.</p>
      </div>
    );
  }

  const tabs: Array<{ id: AdminTab; label: string; icon: typeof Scooter }> = [
    { id: 'models', label: 'Models', icon: Scooter },
    { id: 'variants', label: 'Variants & Prices', icon: Tag },
    { id: 'products', label: 'Spare Parts & Accessories', icon: Package },
    { id: 'batteries', label: 'Batteries', icon: BatteryCharging },
    { id: 'colours', label: 'Colours', icon: Palette },
    { id: 'companies', label: 'Companies', icon: Building2 },
    { id: 'employees', label: 'Employees', icon: Users },
    { id: 'audit', label: 'Audit Log', icon: History },
    { id: 'backup', label: 'Backup', icon: DatabaseBackup },
  ];

  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-extrabold text-[#101020] sm:text-2xl">
          <ShieldCheck className="h-6 w-6 text-[#00A070]" />
          Admin Panel
        </h1>
        <p className="text-xs text-slate-600 sm:text-sm">
          Manage models, prices (all <strong>include GST</strong>), employees, companies, audit log &amp; backups.
        </p>
      </div>

      <div className="flex flex-wrap gap-1.5 pb-1">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition-colors sm:text-sm ${
              tab === id
                ? 'bg-[#101020] text-white shadow-xs'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {tab === 'models' && <ModelsTab />}
      {tab === 'variants' && <VariantsTab />}
      {tab === 'products' && <ProductsTab />}
      {tab === 'batteries' && <BatteriesTab />}
      {tab === 'colours' && <ColoursTab />}
      {tab === 'companies' && <CompaniesTab onUpdated={refreshAccount} />}
      {tab === 'employees' && <EmployeesTab />}
      {tab === 'audit' && <AuditLogTab />}
      {tab === 'backup' && <BackupTab onBackupDone={refreshAccount} />}
    </div>
  );
}

function StatusBanner({ msg }: { msg: { type: 'ok' | 'err'; text: string } | null }) {
  if (!msg) return null;
  return (
    <div
      className={`rounded-xl border px-3.5 py-2.5 text-sm font-medium ${
        msg.type === 'ok'
          ? 'border-[#00A070]/40 bg-[#E6F6F0] text-[#007050]'
          : 'border-red-200 bg-red-50 text-red-800'
      }`}
    >
      {msg.text}
    </div>
  );
}

function ImageUploadField({
  folder,
  value,
  label,
  onUploaded,
  onRemove,
  onError,
}: {
  folder: 'products' | 'models' | 'batteries';
  value: string;
  label: string;
  onUploaded: (newPath: string) => void;
  onRemove: () => void;
  onError: (message: string) => void;
}) {
  const [uploading, setUploading] = useState(false);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const nextPath = await uploadCatalogImage(folder, file);
      onUploaded(nextPath);
    } catch (err) {
      onError((err as Error).message || 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="sm:col-span-2 lg:col-span-3">
      <label className="mb-1 block text-xs font-bold text-slate-700">
        {label} (JPG, PNG, or WebP · auto-resized to ~800px &amp; compressed)
      </label>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <CatalogImage path={value} alt={label} className="h-16 w-16 rounded-lg border border-slate-300 bg-white object-cover" />
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#1090D0] px-3 py-2 font-bold text-white hover:bg-[#006AA8] ${uploading ? 'opacity-60' : ''}`}>
            <Upload className="h-3.5 w-3.5" />
            {uploading ? 'Uploading…' : value ? 'Replace Image' : 'Upload Image'}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              disabled={uploading}
              className="hidden"
              onChange={(e) => {
                void handleFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          {value && (
            <button
              type="button"
              disabled={uploading}
              onClick={onRemove}
              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-3 py-2 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </button>
          )}
        </div>
      </div>
      <p className="mt-1 text-[11px] text-slate-500">
        Changes apply when you save. Cancelling keeps the previous image.
      </p>
    </div>
  );
}

/**
 * Tracks a record's previously saved image path and any newly uploaded files
 * during a form session so storage cleanup runs only after DB save, cancel, or failure.
 */
function useDeferredImageState() {
  const [savedPath, setSavedPath] = useState('');
  const [pendingUploads, setPendingUploads] = useState<string[]>([]);

  const begin = useCallback((initialPath: string | null | undefined) => {
    setSavedPath((initialPath ?? '').trim());
    setPendingUploads([]);
  }, []);

  const trackUpload = useCallback((newPath: string) => {
    setPendingUploads((prev) => [...prev, newPath]);
  }, []);

  const finishSaved = useCallback(async (finalPath: string) => {
    const plan = planImageCleanup({
      savedPath,
      finalPath,
      pendingUploads,
      outcome: 'saved',
    });
    setSavedPath('');
    setPendingUploads([]);
    if (plan.deletePaths.length > 0) {
      await deleteCatalogImages(plan.deletePaths);
    }
  }, [savedPath, pendingUploads]);

  const finishCancelled = useCallback(async () => {
    const plan = planImageCleanup({
      savedPath,
      finalPath: savedPath,
      pendingUploads,
      outcome: 'cancelled',
    });
    setSavedPath('');
    setPendingUploads([]);
    if (plan.deletePaths.length > 0) {
      await deleteCatalogImages(plan.deletePaths);
    }
  }, [savedPath, pendingUploads]);

  const finishFailed = useCallback(async (): Promise<string> => {
    const plan = planImageCleanup({
      savedPath,
      finalPath: savedPath,
      pendingUploads,
      outcome: 'failed',
    });
    setPendingUploads([]);
    if (plan.deletePaths.length > 0) {
      await deleteCatalogImages(plan.deletePaths);
    }
    return plan.nextFormPath;
  }, [savedPath, pendingUploads]);

  return { begin, trackUpload, finishSaved, finishCancelled, finishFailed };
}

/* ============================================================================
 * 1. VEHICLE MODELS
 * ============================================================================ */

function ModelsTab() {
  const [models, setModels] = useState<VehicleModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<Partial<VehicleModel> | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const imageState = useDeferredImageState();

  const openModelForm = (next: Partial<VehicleModel>) => {
    imageState.begin(next.image_url);
    setForm({ ...next });
  };

  const closeModelForm = () => {
    void imageState.finishCancelled();
    setForm(null);
  };

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase.from('vehicle_models').select('*').order('name');
    if (error) setMsg({ type: 'err', text: error.message });
    else setModels((data as VehicleModel[]) ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!form?.name?.trim()) return;
    setSaving(true);
    setMsg(null);
    const payload = {
      name: form.name.trim(),
      old_name: (form.old_name ?? '').trim(),
      hsn_code: (form.hsn_code ?? '8711').trim() || '8711',
      gst_rate_bps: form.gst_rate_bps ?? 500,
      mileage: (form.mileage ?? '').trim(),
      battery_warranty_months: Math.max(0, Math.trunc(form.battery_warranty_months ?? 12)),
      charger_warranty_months: Math.max(0, Math.trunc(form.charger_warranty_months ?? 12)),
      image_url: (form.image_url ?? '').trim(),
      is_active: form.is_active ?? true,
    };
    const res = form.id
      ? await supabase.from('vehicle_models').update(payload).eq('id', form.id)
      : await supabase.from('vehicle_models').insert(payload);
    setSaving(false);
    if (res.error) {
      const restoredPath = await imageState.finishFailed();
      setForm((prev) => (prev ? { ...prev, image_url: restoredPath } : prev));
      setMsg({ type: 'err', text: res.error.message });
    } else {
      await imageState.finishSaved(payload.image_url);
      setMsg({ type: 'ok', text: form.id ? 'Model updated. Saved bills keep their original snapshots.' : 'Model added.' });
      setForm(null);
      await load();
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-4">
        <div>
          <h2 className="text-base font-extrabold text-[#101020]">Vehicle Models</h2>
          <p className="text-xs text-slate-600">Configure HSN, GST %, and battery/charger warranties (months) per model.</p>
        </div>
        <button
          type="button"
          onClick={() =>
            openModelForm({
              name: '',
              old_name: '',
              hsn_code: '8711',
              gst_rate_bps: 500,
              mileage: '',
              battery_warranty_months: 12,
              charger_warranty_months: 12,
              image_url: '',
              is_active: true,
            })
          }
          className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#007050] sm:text-sm"
        >
          <Plus className="h-4 w-4" /> Add Model
        </button>
      </div>

      <StatusBanner msg={msg} />

      {form && (
        <form onSubmit={(e) => void handleSave(e)} className="rounded-2xl border-2 border-[#00A070] bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-extrabold text-[#101020]">{form.id ? 'Edit Model' : 'New Model'}</h3>
            <button type="button" onClick={closeModelForm} className="p-1 text-slate-500"><X className="h-5 w-5" /></button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Model Name *</label>
              <input required value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Old Name (optional)</label>
              <input value={form.old_name ?? ''} onChange={(e) => setForm({ ...form, old_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">HSN Code</label>
              <input value={form.hsn_code ?? '8711'} onChange={(e) => setForm({ ...form, hsn_code: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">GST %</label>
              <select value={form.gst_rate_bps ?? 500} onChange={(e) => setForm({ ...form, gst_rate_bps: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold">
                {GST_RATE_OPTIONS.map((o) => <option key={o.bps} value={o.bps}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Mileage</label>
              <input value={form.mileage ?? ''} onChange={(e) => setForm({ ...form, mileage: e.target.value })} placeholder="e.g. 80 km/charge" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Battery Warranty (months)</label>
              <input type="number" min={0} value={form.battery_warranty_months ?? 0} onChange={(e) => setForm({ ...form, battery_warranty_months: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Charger Warranty (months)</label>
              <input type="number" min={0} value={form.charger_warranty_months ?? 0} onChange={(e) => setForm({ ...form, charger_warranty_months: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums" />
            </div>
            <ImageUploadField
              folder="models"
              value={form.image_url ?? ''}
              label="Model Image"
              onUploaded={(newPath) => {
                imageState.trackUpload(newPath);
                setForm((prev) => (prev ? { ...prev, image_url: newPath } : prev));
              }}
              onRemove={() => setForm((prev) => (prev ? { ...prev, image_url: '' } : prev))}
              onError={(text) => setMsg({ type: 'err', text })}
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={form.is_active ?? true} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} className="h-4 w-4 accent-[#00A070]" />
              Active
            </label>
            <div className="flex gap-2">
              <button type="button" onClick={closeModelForm} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-4 py-2 text-sm font-bold text-white hover:bg-[#007050]">
                <Check className="h-4 w-4" /> {saving ? 'Saving…' : 'Save Model'}
              </button>
            </div>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">Loading models…</div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">Model</th>
                <th className="px-3 py-3">Old Name</th>
                <th className="px-3 py-3">HSN</th>
                <th className="px-3 py-3">GST</th>
                <th className="px-3 py-3">Mileage</th>
                <th className="px-3 py-3">Battery War.</th>
                <th className="px-3 py-3">Charger War.</th>
                <th className="px-3 py-3 text-center">Status</th>
                <th className="px-3 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {models.map((m) => (
                <tr key={m.id} className={m.is_active ? '' : 'opacity-60'}>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <CatalogImage path={m.image_url} alt={m.name} className="h-9 w-9 rounded-lg border border-slate-200 object-cover" />
                      <span className="font-bold text-[#101020]">{m.name}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">{m.old_name || '—'}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{m.hsn_code}</td>
                  <td className="px-3 py-2.5 text-xs font-bold">{formatGstBps(m.gst_rate_bps)}</td>
                  <td className="px-3 py-2.5 text-xs font-medium text-slate-700">{m.mileage || '—'}</td>
                  <td className="px-3 py-2.5 text-xs">{m.battery_warranty_months} mo</td>
                  <td className="px-3 py-2.5 text-xs">{m.charger_warranty_months} mo</td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${m.is_active ? 'bg-[#E6F6F0] text-[#007050]' : 'bg-slate-200 text-slate-600'}`}>
                      {m.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button type="button" onClick={() => openModelForm(m)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100">
                      <Edit3 className="h-3.5 w-3.5" /> Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 2. VARIANTS & PRICES (Model + Battery + Range, tax-inclusive Retail & Dealer)
 * ============================================================================ */

function VariantsTab() {
  const [models, setModels] = useState<VehicleModel[]>([]);
  const [batteries, setBatteries] = useState<BatteryType[]>([]);
  const [variants, setVariants] = useState<ModelVariant[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<Partial<ModelVariant> | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [mRes, bRes, vRes] = await Promise.all([
      supabase.from('vehicle_models').select('*').order('name'),
      supabase.from('battery_types').select('*').order('name'),
      supabase.from('model_variants').select('*').order('range_label'),
    ]);
    if (!mRes.error) setModels((mRes.data as VehicleModel[]) ?? []);
    if (!bRes.error) setBatteries((bRes.data as BatteryType[]) ?? []);
    if (vRes.error) setMsg({ type: 'err', text: vRes.error.message });
    else setVariants((vRes.data as ModelVariant[]) ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? '—';
  const batteryName = (id: string) => batteries.find((b) => b.id === id)?.name ?? '—';

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!form?.model_id || !form?.battery_type_id || !form?.range_label?.trim()) {
      setMsg({ type: 'err', text: 'Select model, battery type, and enter range label.' });
      return;
    }
    if ((form.retail_price_paise ?? 0) <= 0 || (form.dealer_price_paise ?? 0) <= 0) {
      setMsg({ type: 'err', text: 'Both Retail and Dealer prices must be greater than ₹0.' });
      return;
    }
    setSaving(true);
    setMsg(null);
    const payload = {
      model_id: form.model_id,
      battery_type_id: form.battery_type_id,
      range_label: form.range_label.trim(),
      retail_price_paise: form.retail_price_paise ?? 0,
      dealer_price_paise: form.dealer_price_paise ?? 0,
      is_active: form.is_active ?? true,
    };
    const res = form.id
      ? await supabase.from('model_variants').update(payload).eq('id', form.id)
      : await supabase.from('model_variants').insert(payload);
    setSaving(false);
    if (res.error) setMsg({ type: 'err', text: res.error.message });
    else {
      setMsg({ type: 'ok', text: 'Variant saved. Prices include GST; old bills remain unchanged.' });
      setForm(null);
      await load();
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-4">
        <div>
          <h2 className="text-base font-extrabold text-[#101020]">Variants &amp; Prices</h2>
          <p className="text-xs text-slate-600">Model + Battery + Range. All prices entered <strong>INCLUDE GST</strong>.</p>
        </div>
        <button
          type="button"
          onClick={() =>
            setForm({
              model_id: models[0]?.id ?? '',
              battery_type_id: batteries[0]?.id ?? '',
              range_label: '',
              retail_price_paise: 0,
              dealer_price_paise: 0,
              is_active: true,
            })
          }
          className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#007050] sm:text-sm"
        >
          <Plus className="h-4 w-4" /> Add Variant
        </button>
      </div>

      <StatusBanner msg={msg} />

      {form && (
        <form onSubmit={(e) => void handleSave(e)} className="rounded-2xl border-2 border-[#00A070] bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-extrabold text-[#101020]">{form.id ? 'Edit Variant' : 'New Variant'}</h3>
            <button type="button" onClick={() => setForm(null)} className="p-1 text-slate-500"><X className="h-5 w-5" /></button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Model *</label>
              <select required value={form.model_id ?? ''} onChange={(e) => setForm({ ...form, model_id: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm">
                <option value="">Select model…</option>
                {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Battery Type *</label>
              <select required value={form.battery_type_id ?? ''} onChange={(e) => setForm({ ...form, battery_type_id: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm">
                <option value="">Select battery…</option>
                {batteries.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Range Label *</label>
              <input required value={form.range_label ?? ''} onChange={(e) => setForm({ ...form, range_label: e.target.value })} placeholder="e.g. 80 km" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[#007050]">Retail Price (incl. GST) *</label>
              <MoneyInput valuePaise={form.retail_price_paise ?? 0} onChangePaise={(p) => setForm({ ...form, retail_price_paise: p })} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[#006AA8]">Dealer Price (incl. GST) *</label>
              <MoneyInput valuePaise={form.dealer_price_paise ?? 0} onChangePaise={(p) => setForm({ ...form, dealer_price_paise: p })} />
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={form.is_active ?? true} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} className="h-4 w-4 accent-[#00A070]" />
              Active
            </label>
            <div className="flex gap-2">
              <button type="button" onClick={() => setForm(null)} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-4 py-2 text-sm font-bold text-white hover:bg-[#007050]">
                <Check className="h-4 w-4" /> {saving ? 'Saving…' : 'Save Variant'}
              </button>
            </div>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">Loading variants…</div>
      ) : variants.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">
          No variants added yet. Click &ldquo;Add Variant&rdquo; to set battery/range combinations and prices for your models.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">Model</th>
                <th className="px-3 py-3">Battery</th>
                <th className="px-3 py-3">Range</th>
                <th className="px-3 py-3 text-right">Retail (incl.)</th>
                <th className="px-3 py-3 text-right">Dealer (incl.)</th>
                <th className="px-3 py-3 text-center">Status</th>
                <th className="px-3 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {variants.map((v) => (
                <tr key={v.id} className={v.is_active ? '' : 'opacity-60'}>
                  <td className="px-4 py-2.5 font-bold text-[#101020]">{modelName(v.model_id)}</td>
                  <td className="px-3 py-2.5 text-xs">{batteryName(v.battery_type_id)}</td>
                  <td className="px-3 py-2.5 text-xs font-semibold">{v.range_label}</td>
                  <td className="px-3 py-2.5 text-right font-bold text-[#007050] tabular-nums">{formatINR(v.retail_price_paise, { showDecimals: false })}</td>
                  <td className="px-3 py-2.5 text-right font-bold text-[#006AA8] tabular-nums">{formatINR(v.dealer_price_paise, { showDecimals: false })}</td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${v.is_active ? 'bg-[#E6F6F0] text-[#007050]' : 'bg-slate-200 text-slate-600'}`}>
                      {v.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button type="button" onClick={() => setForm(v)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100">
                      <Edit3 className="h-3.5 w-3.5" /> Edit
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 3. SHARED PRODUCTS CATALOGUE (spare_part, accessory, battery)
 * ============================================================================ */

function ProductsTab() {
  const [rows, setRows] = useState<Product[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<'all' | ProductCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<Partial<Product> | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const imageState = useDeferredImageState();

  const openProductForm = (next: Partial<Product>) => {
    imageState.begin(next.image_url);
    setForm({ ...next });
  };

  const closeProductForm = () => {
    void imageState.finishCancelled();
    setForm(null);
  };

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase.from('products').select('*').order('category').order('name');
    if (error) setMsg({ type: 'err', text: error.message });
    else setRows((data as Product[]) ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const q = searchQuery.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
    if (!q) return true;
    return (
      r.name.toLowerCase().includes(q) ||
      r.part_code.toLowerCase().includes(q) ||
      r.description.toLowerCase().includes(q) ||
      r.hsn_code.toLowerCase().includes(q)
    );
  });

  const handleToggleActive = async (p: Product) => {
    setMsg(null);
    const { error } = await supabase
      .from('products')
      .update({ is_active: !p.is_active })
      .eq('id', p.id);
    if (error) setMsg({ type: 'err', text: error.message });
    else {
      setMsg({
        type: 'ok',
        text: `${p.name} ${p.is_active ? 'deactivated' : 'activated'} (logged to Audit Log).`,
      });
      await load();
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!form?.name?.trim()) return;
    if (!form.hsn_code?.trim()) {
      setMsg({ type: 'err', text: 'HSN code is required.' });
      return;
    }
    if (form.gst_rate_bps === undefined || form.gst_rate_bps === null) {
      setMsg({ type: 'err', text: 'GST % is required.' });
      return;
    }
    if ((form.retail_price_paise ?? 0) <= 0 || (form.dealer_price_paise ?? 0) <= 0) {
      setMsg({ type: 'err', text: 'Both Retail and Dealer prices must be greater than ₹0.' });
      return;
    }
    setSaving(true);
    setMsg(null);
    const payload = {
      name: form.name.trim(),
      category: form.category ?? 'spare_part',
      part_code: (form.part_code ?? '').trim(),
      description: (form.description ?? '').trim(),
      hsn_code: form.hsn_code.trim(),
      gst_rate_bps: Number(form.gst_rate_bps),
      retail_price_paise: Math.max(0, Math.trunc(form.retail_price_paise ?? 0)),
      dealer_price_paise: Math.max(0, Math.trunc(form.dealer_price_paise ?? 0)),
      warranty_months:
        form.warranty_months === null || form.warranty_months === undefined || String(form.warranty_months) === ''
          ? null
          : Math.max(0, Math.trunc(Number(form.warranty_months))),
      image_url: (form.image_url ?? '').trim(),
      is_active: form.is_active ?? true,
    };
    const res = form.id
      ? await supabase.from('products').update(payload).eq('id', form.id)
      : await supabase.from('products').insert(payload);
    setSaving(false);
    if (res.error) {
      const restoredPath = await imageState.finishFailed();
      setForm((prev) => (prev ? { ...prev, image_url: restoredPath } : prev));
      setMsg({ type: 'err', text: res.error.message });
    } else {
      await imageState.finishSaved(payload.image_url);
      setMsg({ type: 'ok', text: form.id ? 'Product updated (logged to Audit Log). Saved bills keep their original snapshots.' : 'Product added (logged to Audit Log).' });
      setForm(null);
      await load();
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-4">
        <div>
          <h2 className="text-base font-extrabold text-[#101020]">Spare Parts &amp; Accessories</h2>
          <p className="text-xs text-slate-600">
            Spare parts, accessories &amp; batteries for sale. Both Retail &amp; Dealer prices must be above ₹0 and <strong>INCLUDE GST</strong>.
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            openProductForm({
              name: '',
              category: categoryFilter === 'all' ? 'spare_part' : categoryFilter,
              part_code: '',
              description: '',
              hsn_code: '8714',
              gst_rate_bps: 1800,
              retail_price_paise: 0,
              dealer_price_paise: 0,
              warranty_months: null,
              image_url: '',
              is_active: true,
            })
          }
          className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#007050] sm:text-sm"
        >
          <Plus className="h-4 w-4" /> Add Product
        </button>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {(['all', 'spare_part', 'accessory', 'battery'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold ${
                categoryFilter === cat
                  ? 'bg-[#101020] text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              {cat === 'all' ? `All (${rows.length})` : `${PRODUCT_CATEGORY_LABELS[cat]} (${rows.filter((r) => r.category === cat).length})`}
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name, code, HSN…"
            className="w-full rounded-xl border border-slate-300 bg-white py-1.5 pr-3 pl-9 text-xs sm:text-sm"
          />
        </div>
      </div>

      <StatusBanner msg={msg} />

      {form && (
        <form onSubmit={(e) => void handleSave(e)} className="rounded-2xl border-2 border-[#00A070] bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-extrabold text-[#101020]">{form.id ? 'Edit Product' : 'New Product'}</h3>
            <button type="button" onClick={closeProductForm} className="p-1 text-slate-500"><X className="h-5 w-5" /></button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Product Name *</label>
              <input required value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Controller 60V 30A" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Category *</label>
              <select
                required
                value={form.category ?? 'spare_part'}
                onChange={(e) => {
                  const category = e.target.value as ProductCategory;
                  const defaultHsn = category === 'battery' ? '8507' : '8714';
                  setForm({ ...form, category, hsn_code: form.id ? form.hsn_code : defaultHsn });
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold"
              >
                <option value="spare_part">Spare Part</option>
                <option value="accessory">Accessory</option>
                <option value="battery">Battery</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Part Code (optional)</label>
              <input value={form.part_code ?? ''} onChange={(e) => setForm({ ...form, part_code: e.target.value })} placeholder="e.g. SP-CTRL-60" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">HSN Code *</label>
              <input required value={form.hsn_code ?? ''} onChange={(e) => setForm({ ...form, hsn_code: e.target.value })} placeholder="e.g. 8714 / 8507" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">GST % *</label>
              <select required value={form.gst_rate_bps ?? 1800} onChange={(e) => setForm({ ...form, gst_rate_bps: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold">
                {GST_RATE_OPTIONS.map((o) => <option key={o.bps} value={o.bps}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">Warranty (months, optional)</label>
              <input
                type="number"
                min={0}
                value={form.warranty_months ?? ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    warranty_months: e.target.value === '' ? null : Number(e.target.value),
                  })
                }
                placeholder="Leave blank if none"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[#007050]">Retail Price (incl. GST) *</label>
              <MoneyInput valuePaise={form.retail_price_paise ?? 0} onChangePaise={(p) => setForm({ ...form, retail_price_paise: p })} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-[#006AA8]">Dealer Price (incl. GST) *</label>
              <MoneyInput valuePaise={form.dealer_price_paise ?? 0} onChangePaise={(p) => setForm({ ...form, dealer_price_paise: p })} />
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label className="mb-1 block text-xs font-bold text-slate-700">Description (optional)</label>
              <input value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Specs, compatibility, or notes" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <ImageUploadField
              folder="products"
              value={form.image_url ?? ''}
              label="Product Image"
              onUploaded={(newPath) => {
                imageState.trackUpload(newPath);
                setForm((prev) => (prev ? { ...prev, image_url: newPath } : prev));
              }}
              onRemove={() => setForm((prev) => (prev ? { ...prev, image_url: '' } : prev))}
              onError={(text) => setMsg({ type: 'err', text })}
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" checked={form.is_active ?? true} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} className="h-4 w-4 accent-[#00A070]" />
              Active
            </label>
            <div className="flex gap-2">
              <button type="button" onClick={closeProductForm} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold">Cancel</button>
              <button type="submit" disabled={saving} className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-4 py-2 text-sm font-bold text-white hover:bg-[#007050]">
                <Check className="h-4 w-4" /> {saving ? 'Saving…' : 'Save Product'}
              </button>
            </div>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">Loading products…</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">
          No products in this category yet. Click &ldquo;Add Product&rdquo; to build your spare parts, accessories &amp; batteries catalogue.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-bold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">Product</th>
                <th className="px-3 py-3">Category</th>
                <th className="px-3 py-3">Part Code</th>
                <th className="px-3 py-3">HSN</th>
                <th className="px-3 py-3">GST</th>
                <th className="px-3 py-3 text-right">Retail (incl.)</th>
                <th className="px-3 py-3 text-right">Dealer (incl.)</th>
                <th className="px-3 py-3">Warranty</th>
                <th className="px-3 py-3 text-center">Status</th>
                <th className="px-3 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((p) => (
                <tr key={p.id} className={p.is_active ? '' : 'opacity-60'}>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <CatalogImage path={p.image_url} alt={p.name} className="h-9 w-9 rounded-lg border border-slate-200 object-cover" />
                      <div>
                        <div className="font-bold text-[#101020]">{p.name}</div>
                        {p.description && <div className="text-[11px] text-slate-500">{p.description}</div>}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-xs font-semibold">{PRODUCT_CATEGORY_LABELS[p.category]}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{p.part_code || '—'}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">{p.hsn_code}</td>
                  <td className="px-3 py-2.5 text-xs font-bold">{formatGstBps(p.gst_rate_bps)}</td>
                  <td className="px-3 py-2.5 text-right font-bold text-[#007050] tabular-nums">{formatINR(p.retail_price_paise, { showDecimals: false })}</td>
                  <td className="px-3 py-2.5 text-right font-bold text-[#006AA8] tabular-nums">{formatINR(p.dealer_price_paise, { showDecimals: false })}</td>
                  <td className="px-3 py-2.5 text-xs">{p.warranty_months != null ? `${p.warranty_months} mo` : '—'}</td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${p.is_active ? 'bg-[#E6F6F0] text-[#007050]' : 'bg-slate-200 text-slate-600'}`}>
                      {p.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button type="button" onClick={() => openProductForm(p)} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100">
                        <Edit3 className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleActive(p)}
                        className={`rounded-lg border px-2 py-1 text-xs font-semibold ${
                          p.is_active
                            ? 'border-red-200 text-red-700 hover:bg-red-50'
                            : 'border-[#00A070]/40 bg-[#E6F6F0] text-[#007050]'
                        }`}
                      >
                        {p.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 4. BATTERY TYPES
 * ============================================================================ */

function BatteriesTab() {
  const [rows, setRows] = useState<BatteryType[]>([]);
  const [form, setForm] = useState<Partial<BatteryType> | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const imageState = useDeferredImageState();

  const openBatteryForm = (next: Partial<BatteryType>) => {
    imageState.begin(next.image_url);
    setForm({ ...next });
  };

  const closeBatteryForm = () => {
    void imageState.finishCancelled();
    setForm(null);
  };

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('battery_types').select('*').order('name');
    if (error) setMsg({ type: 'err', text: error.message });
    else setRows((data as BatteryType[]) ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!form?.name?.trim()) return;
    const payload = {
      name: form.name.trim(),
      description: (form.description ?? '').trim(),
      image_url: (form.image_url ?? '').trim(),
      is_active: form.is_active ?? true,
    };
    const res = form.id
      ? await supabase.from('battery_types').update(payload).eq('id', form.id)
      : await supabase.from('battery_types').insert(payload);
    if (res.error) {
      const restoredPath = await imageState.finishFailed();
      setForm((prev) => (prev ? { ...prev, image_url: restoredPath } : prev));
      setMsg({ type: 'err', text: res.error.message });
    } else {
      await imageState.finishSaved(payload.image_url);
      setMsg({ type: 'ok', text: 'Battery type saved.' });
      setForm(null);
      await load();
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-extrabold text-[#101020]">Battery Types</h2>
        <button type="button" onClick={() => openBatteryForm({ name: '', description: '', image_url: '', is_active: true })} className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-3.5 py-2 text-xs font-bold text-white sm:text-sm">
          <Plus className="h-4 w-4" /> Add Battery
        </button>
      </div>
      <StatusBanner msg={msg} />
      {form && (
        <form onSubmit={(e) => void handleSave(e)} className="grid grid-cols-1 gap-3 rounded-2xl border-2 border-[#00A070] bg-white p-4 sm:grid-cols-2 lg:grid-cols-3">
          <input required placeholder="Name (e.g. LFP 60V 30Ah)" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input placeholder="Description (optional)" value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-sm font-semibold">
              <input type="checkbox" checked={form.is_active ?? true} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} className="h-4 w-4 accent-[#00A070]" />
              Active
            </label>
            <div className="flex gap-1.5">
              <button type="button" onClick={closeBatteryForm} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">Cancel</button>
              <button type="submit" className="rounded-lg bg-[#00A070] px-3 py-1.5 text-xs font-bold text-white">Save</button>
            </div>
          </div>
          <ImageUploadField
            folder="batteries"
            value={form.image_url ?? ''}
            label="Battery Image"
            onUploaded={(newPath) => {
              imageState.trackUpload(newPath);
              setForm((prev) => (prev ? { ...prev, image_url: newPath } : prev));
            }}
            onRemove={() => setForm((prev) => (prev ? { ...prev, image_url: '' } : prev))}
            onError={(text) => setMsg({ type: 'err', text })}
          />
        </form>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((r) => (
          <div key={r.id} className={`flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3.5 ${r.is_active ? '' : 'opacity-60'}`}>
            <div className="flex items-center gap-2.5">
              <CatalogImage path={r.image_url} alt={r.name} className="h-10 w-10 rounded-lg border border-slate-200 object-cover" />
              <div>
                <div className="font-bold text-[#101020]">{r.name}</div>
                {r.description && <div className="text-xs text-slate-500">{r.description}</div>}
              </div>
            </div>
            <button type="button" onClick={() => openBatteryForm(r)} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-100">Edit</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. COLOURS
 * ============================================================================ */

function ColoursTab() {
  const [rows, setRows] = useState<Colour[]>([]);
  const [form, setForm] = useState<Partial<Colour> | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('colours').select('*').order('name');
    if (error) setMsg({ type: 'err', text: error.message });
    else setRows((data as Colour[]) ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!form?.name?.trim()) return;
    const payload = {
      name: form.name.trim(),
      hex_code: (form.hex_code ?? '').trim(),
      is_active: form.is_active ?? true,
    };
    const res = form.id
      ? await supabase.from('colours').update(payload).eq('id', form.id)
      : await supabase.from('colours').insert(payload);
    if (res.error) setMsg({ type: 'err', text: res.error.message });
    else {
      setMsg({ type: 'ok', text: 'Colour saved.' });
      setForm(null);
      await load();
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-extrabold text-[#101020]">Colours</h2>
        <button type="button" onClick={() => setForm({ name: '', hex_code: '#00A070', is_active: true })} className="inline-flex items-center gap-1 rounded-xl bg-[#00A070] px-3.5 py-2 text-xs font-bold text-white sm:text-sm">
          <Plus className="h-4 w-4" /> Add Colour
        </button>
      </div>
      <StatusBanner msg={msg} />
      {form && (
        <form onSubmit={(e) => void handleSave(e)} className="flex flex-wrap items-center gap-3 rounded-2xl border-2 border-[#00A070] bg-white p-4">
          <input required placeholder="Colour name" value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} className="min-w-[160px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input type="color" value={form.hex_code || '#00A070'} onChange={(e) => setForm({ ...form, hex_code: e.target.value })} className="h-9 w-12 cursor-pointer rounded border border-slate-300" />
          <label className="flex items-center gap-1.5 text-sm font-semibold">
            <input type="checkbox" checked={form.is_active ?? true} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} className="h-4 w-4 accent-[#00A070]" />
            Active
          </label>
          <button type="button" onClick={() => setForm(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold">Cancel</button>
          <button type="submit" className="rounded-lg bg-[#00A070] px-3 py-1.5 text-xs font-bold text-white">Save</button>
        </form>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {rows.map((r) => (
          <div key={r.id} className={`flex items-center justify-between rounded-xl border border-slate-200 bg-white p-3 ${r.is_active ? '' : 'opacity-60'}`}>
            <div className="flex items-center gap-2">
              <span className="h-5 w-5 rounded-full border border-slate-300" style={{ backgroundColor: r.hex_code || '#e2e8f0' }} />
              <span className="text-sm font-bold text-[#101020]">{r.name}</span>
            </div>
            <button type="button" onClick={() => setForm(r)} className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold hover:bg-slate-100">Edit</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============================================================================
 * 5. COMPANIES
 * ============================================================================ */

async function compressQrFileToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose an image file (PNG, JPG, or WebP).');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image.'));
      el.src = objectUrl;
    });
    const maxDim = 420;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function CompaniesTab({ onUpdated }: { onUpdated: () => Promise<void> }) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [editing, setEditing] = useState<Company | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data } = await supabase.from('companies').select('*').order('invoice_prefix');
    setCompanies((data as Company[]) ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleQrUpload = async (file: File | undefined) => {
    if (!file || !editing) return;
    setMsg(null);
    try {
      const dataUrl = await compressQrFileToDataUrl(file);
      setEditing({ ...editing, upi_qr_url: dataUrl });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message });
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    const { error } = await supabase
      .from('companies')
      .update({
        address_line: editing.address_line.trim(),
        city: editing.city.trim(),
        pincode: editing.pincode.trim(),
        phone: editing.phone.trim(),
        email: editing.email.trim(),
        bank_name: editing.bank_name.trim(),
        bank_account_no: editing.bank_account_no.trim(),
        bank_ifsc: editing.bank_ifsc.trim().toUpperCase(),
        bank_branch: editing.bank_branch.trim(),
        upi_id: editing.upi_id.trim(),
        upi_qr_url: editing.upi_qr_url ?? '',
        default_terms: editing.default_terms,
      })
      .eq('id', editing.id);
    setSaving(false);
    if (error) setMsg({ type: 'err', text: error.message });
    else {
      setMsg({ type: 'ok', text: `Updated ${editing.name}. Saved bills keep their original snapshots.` });
      setEditing(null);
      await load();
      await onUpdated();
    }
  };

  return (
    <div className="space-y-4">
      <StatusBanner msg={msg} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {companies.map((c) => (
          <div key={c.id} className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <BrandLogo mode={c.logo_mode} companyName={c.name} size="md" />
                <div>
                  <h3 className="font-extrabold text-[#101020]">{c.name}</h3>
                  <p className="text-xs text-slate-600">{c.address_line}, {c.city} {c.pincode}</p>
                  <p className="font-mono text-xs font-bold">GSTIN: {c.gstin} · {c.invoice_prefix}</p>
                </div>
              </div>
              <button type="button" onClick={() => setEditing({ ...c })} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold hover:bg-slate-100">Edit</button>
            </div>
            <div className="mt-3 flex items-center gap-3 border-t border-slate-100 pt-3 text-xs">
              {c.upi_qr_url ? (
                <img src={c.upi_qr_url} alt={`${c.name} UPI QR`} className="h-14 w-14 rounded-lg border border-slate-200 object-contain p-0.5 bg-white" />
              ) : (
                <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-dashed border-slate-300 text-[10px] font-semibold text-slate-400">
                  No QR
                </div>
              )}
              <div>
                <div className="font-bold text-[#101020]">UPI QR Code</div>
                <div className="text-slate-500">
                  {c.upi_id || 'No UPI ID set'} · {c.upi_qr_url ? 'Uploaded (shown on bills & PDF)' : 'Click Edit to upload'}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {editing && (
        <form onSubmit={(e) => void handleSave(e)} className="rounded-2xl border-2 border-[#101020] bg-white p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-extrabold text-[#101020]">Edit {editing.name}</h3>
            <button type="button" onClick={() => setEditing(null)} className="p-1 text-slate-500"><X className="h-5 w-5" /></button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div><label className="mb-1 block text-xs font-bold">Address Line</label><input value={editing.address_line} onChange={(e) => setEditing({ ...editing, address_line: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">City</label><input value={editing.city} onChange={(e) => setEditing({ ...editing, city: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">Pincode</label><input value={editing.pincode} onChange={(e) => setEditing({ ...editing, pincode: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">Phone</label><input value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">Email</label><input value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">UPI ID</label><input value={editing.upi_id} onChange={(e) => setEditing({ ...editing, upi_id: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">Bank Name</label><input value={editing.bank_name} onChange={(e) => setEditing({ ...editing, bank_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">Account No.</label><input value={editing.bank_account_no} onChange={(e) => setEditing({ ...editing, bank_account_no: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" /></div>
            <div><label className="mb-1 block text-xs font-bold">IFSC</label><input value={editing.bank_ifsc} onChange={(e) => setEditing({ ...editing, bank_ifsc: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase" /></div>
            <div className="sm:col-span-2 lg:col-span-3"><label className="mb-1 block text-xs font-bold">Bank Branch</label><input value={editing.bank_branch} onChange={(e) => setEditing({ ...editing, bank_branch: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label className="mb-1 block text-xs font-bold">UPI QR Code (separate per company)</label>
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                {editing.upi_qr_url ? (
                  <img
                    src={editing.upi_qr_url}
                    alt={`${editing.name} UPI QR preview`}
                    className="h-28 w-28 rounded-lg border border-slate-300 bg-white object-contain p-1"
                  />
                ) : (
                  <div className="flex h-28 w-28 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white text-xs text-slate-400">
                    No QR code
                  </div>
                )}
                <div className="space-y-2 text-xs">
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#1090D0] px-3 py-2 font-bold text-white hover:bg-[#006AA8]">
                      <Upload className="h-3.5 w-3.5" />
                      {editing.upi_qr_url ? 'Replace QR Image' : 'Upload QR Image'}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          void handleQrUpload(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {editing.upi_qr_url && (
                      <button
                        type="button"
                        onClick={() => setEditing({ ...editing, upi_qr_url: '' })}
                        className="rounded-lg border border-red-200 bg-white px-3 py-2 font-semibold text-red-700 hover:bg-red-50"
                      >
                        Remove QR
                      </button>
                    )}
                  </div>
                  <p className="text-slate-600">
                    Upload the PhonePe / GPay / Paytm QR image for <strong>{editing.name}</strong>. Automatically resized for fast printing on invoices &amp; PDFs.
                  </p>
                </div>
              </div>
            </div>
            <div className="sm:col-span-2 lg:col-span-3"><label className="mb-1 block text-xs font-bold">Terms &amp; Conditions (prefilled on new bills)</label><textarea rows={5} value={editing.default_terms} onChange={(e) => setEditing({ ...editing, default_terms: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(null)} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-[#00A070] px-5 py-2 text-sm font-bold text-white">{saving ? 'Saving…' : 'Save Defaults'}</button>
          </div>
        </form>
      )}
    </div>
  );
}

/* ============================================================================
 * 6. EMPLOYEES
 * ============================================================================ */

function EmployeesTab() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [assignments, setAssignments] = useState<UserCompany[]>([]);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async () => {
    const [p, c, a] = await Promise.all([
      supabase.from('profiles').select('*').order('role').order('email'),
      supabase.from('companies').select('*').order('invoice_prefix'),
      supabase.from('user_companies').select('user_id, company_id'),
    ]);
    setProfiles((p.data as Profile[]) ?? []);
    setCompanies((c.data as Company[]) ?? []);
    setAssignments((a.data as UserCompany[]) ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const has = (uid: string, cid: string) => assignments.some((a) => a.user_id === uid && a.company_id === cid);

  const toggleAssign = async (uid: string, cid: string) => {
    const res = has(uid, cid)
      ? await supabase.from('user_companies').delete().eq('user_id', uid).eq('company_id', cid)
      : await supabase.from('user_companies').insert({ user_id: uid, company_id: cid });
    if (res.error) setMsg({ type: 'err', text: res.error.message });
    else await load();
  };

  const toggleActive = async (p: Profile) => {
    setMsg(null);
    const nextActive = !p.is_active;
    const { error } = await supabase.from('profiles').update({ is_active: nextActive }).eq('id', p.id);
    if (error) setMsg({ type: 'err', text: error.message });
    else {
      setMsg({
        type: 'ok',
        text: nextActive
          ? `Activated ${p.email}. Assign their company access if not already selected.`
          : `Deactivated ${p.email}.`,
      });
      await load();
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-[#1090D0]/40 bg-[#E6F4FC] px-4 py-3 text-xs text-[#101020]">
        Add new employees in <strong>Supabase Dashboard → Authentication → Users → Add user</strong> (check <em>Auto Confirm User</em>). New accounts start <strong>Inactive</strong> until you click <strong>Activate</strong> below and assign company access.
      </div>
      <StatusBanner msg={msg} />
      <div className="space-y-2.5">
        {profiles.map((p) => (
          <div key={p.id} className={`flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between ${p.is_active ? '' : 'opacity-65'}`}>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-extrabold text-[#101020]">{p.full_name || p.email}</span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${p.role === 'admin' ? 'bg-[#FEF7E0] border border-[#F0B010]' : 'bg-slate-100 text-slate-700'}`}>{p.role}</span>
                {!p.is_active && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">Inactive</span>}
              </div>
              <p className="text-xs text-slate-500">{p.email}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {p.role === 'admin' ? (
                <span className="rounded-lg bg-[#E6F6F0] px-3 py-1.5 text-xs font-bold text-[#007050]">Both Companies</span>
              ) : (
                <>
                  {companies.map((c) => {
                    const active = has(p.id, c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => void toggleAssign(p.id, c.id)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold ${
                          active ? 'border-[#00A070] bg-[#E6F6F0] text-[#007050]' : 'border-slate-300 bg-white text-slate-500'
                        }`}
                      >
                        {active && <Check className="h-3.5 w-3.5" />} {c.invoice_prefix} {c.city}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => void toggleActive(p)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${p.is_active ? 'border-red-200 text-red-700 hover:bg-red-50' : 'border-[#00A070] bg-[#00A070] text-white hover:bg-[#007050]'}`}
                  >
                    {p.is_active ? 'Deactivate' : 'Activate'}
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============================================================================
 * 7. AUDIT LOG (Admin read-only, append-only, paged)
 * ============================================================================ */

const AUDIT_PAGE_SIZE = 50;

function AuditLogTab() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    supabase
      .from('audit_log')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + AUDIT_PAGE_SIZE - 1)
      .then(({ data, count }) => {
        if (!active) return;
        setLogs((data as AuditLogEntry[]) ?? []);
        setTotalCount(count ?? 0);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [offset]);

  if (loading && logs.length === 0) {
    return <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">Loading audit log…</div>;
  }

  const rangeStart = totalCount === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + logs.length, totalCount);
  const canPrev = offset > 0;
  const canNext = offset + AUDIT_PAGE_SIZE < totalCount;

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
        Append-only security log of every bill <strong>create</strong>, <strong>update</strong>, <strong>payment</strong>, <strong>cancel</strong>, and <strong>backup</strong>. Nobody can edit or delete these entries.
      </div>
      {logs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">No audit events recorded yet.</div>
      ) : (
        <div className="space-y-2">
          {logs.map((log) => (
            <div key={log.id} className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`rounded-full px-2 py-0.5 font-bold uppercase ${
                    log.action === 'cancel' ? 'bg-red-100 text-red-800'
                    : log.action === 'create' ? 'bg-[#E6F6F0] text-[#007050]'
                    : log.action === 'payment' ? 'bg-[#E6F4FC] text-[#006AA8]'
                    : 'bg-slate-100 text-slate-700'
                  }`}>
                    {log.action}
                  </span>
                  <span className="font-bold text-[#101020]">{log.entity_type}</span>
                  <span className="text-slate-600">by <strong>{log.actor_email || 'system'}</strong></span>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-500">
                  <span>{new Date(log.created_at).toLocaleString('en-IN')}</span>
                  <button
                    type="button"
                    onClick={() => setExpandedId(expandedId === log.id ? null : log.id)}
                    className="rounded border border-slate-200 px-2 py-0.5 font-semibold text-[#101020] hover:bg-slate-100"
                  >
                    {expandedId === log.id ? 'Hide JSON' : 'Details'}
                  </button>
                </div>
              </div>
              {expandedId === log.id && (
                <div className="mt-2 grid grid-cols-1 gap-2 border-t border-slate-100 pt-2 lg:grid-cols-2">
                  <div>
                    <div className="mb-1 text-[10px] font-bold uppercase text-slate-500">Old</div>
                    <pre className="max-h-60 overflow-auto rounded-lg bg-slate-50 p-2 text-[10px] text-slate-800">
                      {log.old_data ? JSON.stringify(log.old_data, null, 2) : '—'}
                    </pre>
                  </div>
                  <div>
                    <div className="mb-1 text-[10px] font-bold uppercase text-slate-500">New</div>
                    <pre className="max-h-60 overflow-auto rounded-lg bg-slate-50 p-2 text-[10px] text-slate-800">
                      {log.new_data ? JSON.stringify(log.new_data, null, 2) : '—'}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs">
            <span className="text-slate-600">
              Showing <strong className="tabular-nums">{rangeStart.toLocaleString('en-IN')}–{rangeEnd.toLocaleString('en-IN')}</strong> of{' '}
              <strong className="tabular-nums">{totalCount.toLocaleString('en-IN')}</strong> events
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!canPrev || loading}
                onClick={() => setOffset((o) => Math.max(0, o - AUDIT_PAGE_SIZE))}
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-[#101020] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!canNext || loading}
                onClick={() => setOffset((o) => o + AUDIT_PAGE_SIZE)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-[#101020] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 8. BACKUP EXPORT (chunked 500-row pages so >1000 rows never truncate)
 * ============================================================================ */

const BACKUP_TABLES = [
  'companies',
  'profiles',
  'user_companies',
  'vehicle_models',
  'battery_types',
  'colours',
  'model_variants',
  'products',
  'customers',
  'invoices',
  'invoice_items',
  'invoice_vehicle_units',
  'payments',
  'audit_log',
] as const;

const BACKUP_PAGE_SIZE = 500;

interface BackupPageResponse {
  table: string;
  total_count: number;
  limit: number;
  offset: number;
  rows: unknown[];
}

function BackupTab({ onBackupDone }: { onBackupDone: () => Promise<void> }) {
  const { companies } = useAuth();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const lastBackup = companies.map((c) => c.last_backup_at).filter(Boolean).sort().pop() ?? null;

  const handleExport = async () => {
    setBusy(true);
    setMsg(null);
    setProgress('Starting backup export…');
    try {
      const tables: Record<string, unknown[]> = {};
      let grandRowCount = 0;

      for (const table of BACKUP_TABLES) {
        const collected: unknown[] = [];
        let pageOffset = 0;
        let total = 0;

        while (true) {
          setProgress(
            total > 0
              ? `Exporting ${table} (${pageOffset.toLocaleString('en-IN')} / ${total.toLocaleString('en-IN')})…`
              : `Exporting ${table}…`,
          );
          const { data, error } = await supabase.rpc('export_backup_page', {
            p_table: table,
            p_limit: BACKUP_PAGE_SIZE,
            p_offset: pageOffset,
          });
          if (error || !data) {
            throw new Error(error?.message ?? `Failed exporting ${table}.`);
          }
          const page = data as BackupPageResponse;
          const pageRows = Array.isArray(page.rows) ? page.rows : [];
          total = Number(page.total_count ?? 0);
          collected.push(...pageRows);
          pageOffset += pageRows.length;
          if (pageRows.length === 0 || pageOffset >= total) break;
        }

        tables[table] = collected;
        grandRowCount += collected.length;
      }

      setProgress('Recording backup timestamp…');
      const { data: exportedAt, error: markErr } = await supabase.rpc('mark_backup_completed');
      if (markErr) throw new Error(markErr.message);

      const payload = {
        exported_at: typeof exportedAt === 'string' ? exportedAt : new Date().toISOString(),
        version: '2.0',
        tables,
      };

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lucky-billing-backup-${todayISODate()}.json`;
      a.click();
      URL.revokeObjectURL(url);

      await onBackupDone();
      setMsg({
        type: 'ok',
        text: `Full database backup downloaded (${grandRowCount.toLocaleString('en-IN')} rows across ${BACKUP_TABLES.length} tables).`,
      });
    } catch (err) {
      setMsg({ type: 'err', text: (err as Error).message || 'Backup failed.' });
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-base font-extrabold text-[#101020]">Full Database Backup</h2>
        <p className="mt-1 text-sm text-slate-600">
          Exports all 14 tables in 500-row pages (no 1,000-row limit) into one downloadable JSON file compatible with <code>scripts/restore-backup.mjs</code>.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="text-sm">
            <span className="text-slate-600">Last backup: </span>
            <strong className="text-[#101020]">
              {lastBackup ? new Date(lastBackup).toLocaleString('en-IN') : 'Never'}
            </strong>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#00A070] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#007050] disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            {busy ? 'Exporting…' : 'Export Full Backup (.json)'}
          </button>
        </div>
        {progress && (
          <div className="mt-2 text-xs font-semibold text-[#006AA8]">{progress}</div>
        )}
        <div className="mt-3"><StatusBanner msg={msg} /></div>
      </div>

      <div className="rounded-2xl border border-[#1090D0]/30 bg-[#E6F4FC] p-4 text-xs text-[#101020]">
        <p className="font-bold text-[#006AA8]">How to store &amp; restore</p>
        <ul className="mt-1 list-disc space-y-1 pl-4">
          <li>Download weekly and save a copy to Google Drive / external USB drive.</li>
          <li>See <code>supabase/SETUP.md</code> for step-by-step SQL restore instructions.</li>
        </ul>
      </div>
    </div>
  );
}
