export type Alias = { customerId: string; aliasName: string; custDrawingNo: string };
export type Dims = { od: string; id: string; length: string; width: string; notes: string };
export type Product = {
  id: string; code: string; codeNorm: string; name: string; material: string; type: 'single' | 'assembly'; uom: string; weight: number | null;
  hsn: string; customerDrawingNo: string; suruDrawingNo: string; aliases: Alias[]; dims: Dims; status: string; updatedAt: string | null;
  version: number; hasBom: boolean; hasRouting: boolean; documents: import('../../lib/api').FileRef[];
};
export type Material = { stockItemId: string; partNo: string; type: string; qtyPerPiece: number; unit: string };
export type Component = { partNo: string; qty: number };
export type Consumable = { name: string; qty: number; unit: string };
export type Finished = { weight?: string; weightUnit?: string; length?: string; lengthUnit?: string; width?: string; widthUnit?: string };
export type Bom = {
  id: string; code: string; name: string; description: string; partType: 'single' | 'assembly'; baseMaterial: string; revision: string;
  wastagePct: number; route: '' | 'inhouse' | 'outsourced'; vendorId: string; rmSupply: '' | 'suru' | 'vendor'; rate: number | null;
  dimensions: string; finished: Finished; materials: Material[]; components: Component[]; consumables: Consumable[];
  history: { revision: string; savedAt: string; savedBy: string; materials: Material[]; components: Component[]; wastagePct: number }[];
  lockedByOrder: string | null; updatedAt: string | null; version: number;
};
export type RoutingStage = { stageId: string; stageName: string; type: 'inhouse' | 'outsourced'; vendorId: string; estimatedDays: number; hasQCAfter: boolean };
export type Routing = {
  id: string; code: string; routeVersion: number; status: 'active' | 'locked' | 'superseded'; stages: RoutingStage[]; notes: string;
  lockedAt: string | null; lockedBy: string | null; createdAt: string | null; version: number; totalDays: number;
};
export type ProductDetail = {
  product: Product; bom: Bom | null; routings: Routing[];
  stock: { rm: { onHand: number; uom: string } | null; fg: { onHand: number; allocated: number; available: number; uom: string } | null };
};
export type RmItem = { id: string; code: string; name: string; grade: string; shape: string; size: string; uom: string };
export type Vendor = { id: string; name: string; active: boolean };
export type StageMaster = { id: string; name: string; category: string; canQcAfter: boolean };

export const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
export const sectionHead = { fontSize: 11, fontWeight: 600, color: '#888', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '.5px' } as const;
