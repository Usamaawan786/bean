import { useState } from "react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Upload, Loader2, FileSpreadsheet } from "lucide-react";
import { toast } from "sonner";

const HEADER_ALIASES = {
  name: ["name", "item", "itemname", "ingredient", "ingredientname"],
  sku: ["sku", "code", "itemcode"],
  category: ["category", "group"],
  base_unit: ["baseunit", "unit"],
  storage_unit: ["storageunit", "packageunit", "purchaseunit"],
  conversion_rate: ["conversionrate", "conversion"],
  min_par_level_base_qty: ["minparlevelbaseqty", "minpar", "minparlevel", "reorderlevel"],
  cost_per_base_unit: ["costperbaseunit", "cost", "unitcost"],
  current_stock_base_qty: ["currentstockbaseqty", "currentstock", "stock", "openingstock"],
  supplier: ["supplier", "vendor"]
};

const key = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function normaliseUnit(raw) {
  const u = key(raw);
  if (["g", "gm", "gms", "gram", "grams"].includes(u)) return "grams";
  if (["ml", "l", "ltr", "litre", "liter", "litres", "millilitre", "milliliter"].includes(u)) return "ml";
  if (["pc", "pcs", "piece", "pieces", "unit", "units"].includes(u)) return "pieces";
  return "grams";
}

// Splits one CSV line on commas, keeping quoted fields (with "" escapes) intact.
function splitLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

function parseCsv(text) {
  const rows = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (rows.length < 2) return { rows: [], error: "The file needs a header row and at least one item." };

  const headers = splitLine(rows[0]).map(key);
  const fieldFor = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    const idx = headers.findIndex((h) => aliases.includes(h));
    if (idx !== -1) fieldFor[field] = idx;
  }
  if (fieldFor.name === undefined) {
    return { rows: [], error: "No name column found. Add a header called name (or item / ingredient)." };
  }

  const parsed = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = splitLine(rows[r]);
    const get = (field) => (fieldFor[field] === undefined ? "" : cells[fieldFor[field]] || "");
    const name = get("name");
    if (!name) continue;
    const cost = parseFloat(get("cost_per_base_unit")) || 0;
    parsed.push({
      name,
      sku: get("sku"),
      category: get("category"),
      base_unit: normaliseUnit(get("base_unit")),
      storage_unit: get("storage_unit"),
      conversion_rate: parseFloat(get("conversion_rate")) || 1,
      min_par_level_base_qty: parseFloat(get("min_par_level_base_qty")) || 0,
      cost_per_base_unit: cost,
      current_stock_base_qty: parseFloat(get("current_stock_base_qty")) || 0,
      supplier: get("supplier"),
      moving_average_cost: cost
    });
  }
  return { rows: parsed, error: "" };
}

// Bulk import of inventory items from a CSV. Creates them in batches so any
// number of rows goes through in one upload, and skips names that already exist.
export default function BulkItemImport({ existingNames = [], onImported }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);

  const existing = new Set(existingNames.map((n) => key(n)));
  const fresh = rows.filter((r) => !existing.has(key(r.name)));
  const duplicates = rows.length - fresh.length;

  const reset = () => {
    setRows([]);
    setFileName("");
    setError("");
    setDone(0);
  };

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    setDone(0);
    const text = await file.text();
    const { rows: parsed, error: parseError } = parseCsv(text);
    setFileName(file.name);
    setRows(parsed);
    setError(parseError);
  };

  const handleImport = async () => {
    setBusy(true);
    setError("");
    setDone(0);
    try {
      for (let i = 0; i < fresh.length; i += 50) {
        await base44.entities.InventoryItem.bulkCreate(fresh.slice(i, i + 50));
        setDone(Math.min(i + 50, fresh.length));
      }
      toast.success(`${fresh.length} item${fresh.length === 1 ? "" : "s"} imported`);
      onImported?.();
      setOpen(false);
      reset();
    } catch (err) {
      setError(err?.message || "Import failed. Items already added were kept.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="outline" onClick={() => { reset(); setOpen(true); }}>
        <Upload className="h-4 w-4 mr-2" />Bulk Import
      </Button>

      <Dialog open={open} onOpenChange={(v) => { if (!busy) { setOpen(v); if (!v) reset(); } }}>
        <DialogContent className="max-w-lg rounded-3xl">
          <DialogHeader><DialogTitle>Bulk Import Ingredients</DialogTitle></DialogHeader>

          <div className="space-y-3">
            <p className="text-xs text-[#8B7355]">
              Upload a CSV with a header row. Only <strong>name</strong> is required; you can also include sku, category,
              base_unit (grams / ml / pieces), storage_unit, conversion_rate, min_par_level_base_qty, cost_per_base_unit,
              current_stock_base_qty and supplier. Any number of rows is fine.
            </p>

            <label className="flex items-center justify-center gap-2 w-full rounded-xl border-2 border-dashed border-[#D4C4B0] py-6 cursor-pointer hover:border-[#8B7355]">
              <FileSpreadsheet className="h-5 w-5 text-[#8B7355]" />
              <span className="text-sm text-[#5C4A3A]">{fileName || "Choose a CSV file"}</span>
              <input type="file" accept=".csv,text/csv" className="hidden" disabled={busy} onChange={handleFile} />
            </label>

            {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>}

            {rows.length > 0 && !error && (
              <div className="text-sm text-[#5C4A3A] bg-[#F5F1ED] rounded-xl px-3 py-2">
                <strong>{rows.length}</strong> rows read · <strong>{fresh.length}</strong> to import
                {duplicates > 0 ? ` · ${duplicates} skipped (name already exists)` : ""}
                {busy && <span className="block text-xs text-[#8B7355] mt-1">Imported {done} of {fresh.length}…</span>}
              </div>
            )}

            <div className="flex gap-3 pt-1">
              <Button type="button" variant="outline" className="flex-1" disabled={busy} onClick={() => { setOpen(false); reset(); }}>
                Cancel
              </Button>
              <Button
                className="flex-1 bg-[#8B7355] hover:bg-[#6B5744]"
                disabled={busy || fresh.length === 0 || !!error}
                onClick={handleImport}
              >
                {busy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
                {busy ? "Importing…" : `Import ${fresh.length || ""}`.trim()}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}