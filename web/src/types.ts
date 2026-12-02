// Mirrors the UI payloads the API sends (see src/tools.ts in the server).

export interface ProductCard {
  sku: string;
  name: string;
  variant?: string;
  price: string;
  regularPrice?: string;
  inStock: boolean;
  imageUrl?: string;
}

export interface QuoteView {
  lines: { sku: string; name: string; quantity: number; unitPrice: string; lineTotal: string }[];
  subtotal: string;
  discount: { code: string; percentOff: number; amount: string } | null;
  deliveryFee: string | null;
  deliveryZone: string | null;
  total: string;
}

export interface Address {
  line1: string;
  area?: string;
  city: string;
  postalCode?: string;
  country: string;
}

export type UiPayload =
  | { type: "products"; products: ProductCard[] }
  | { type: "quote"; quote: QuoteView }
  | { type: "order"; orderNumber: string; quote: QuoteView; shipTo: Address; customerName: string; phone: string };

export type Part = { kind: "text"; text: string } | { kind: "ui"; ui: UiPayload };

export type ChatMessage =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; parts: Part[]; pending: boolean; activity?: string; error?: string };
