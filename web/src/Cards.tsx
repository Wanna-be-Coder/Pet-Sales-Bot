import { useState } from "react";
import type { ProductCard, QuoteView, UiPayload } from "./types";

export function ProductCards({ products, onAdd, disabled }: { products: ProductCard[]; onAdd: (p: ProductCard) => void; disabled: boolean }) {
  const [added, setAdded] = useState<Set<string>>(new Set());
  return (
    <div className="product-row" role="list">
      {products.map((p) => (
        <article className="product-card" key={p.sku} role="listitem">
          <div className="product-img">
            {p.imageUrl ? <img src={p.imageUrl} alt={p.name} loading="lazy" /> : <span aria-hidden>🐾</span>}
            {p.regularPrice && <span className="badge">Sale</span>}
          </div>
          <div className="product-body">
            <h4 title={p.name}>{p.name}</h4>
            {p.variant && <span className="variant">{p.variant}</span>}
            <div className="price">
              <strong>{p.price}</strong>
              {p.regularPrice && <s>{p.regularPrice}</s>}
            </div>
            <button
              className="add-btn"
              disabled={!p.inStock || disabled || added.has(p.sku)}
              onClick={() => {
                setAdded((s) => new Set(s).add(p.sku));
                onAdd(p);
              }}
            >
              {!p.inStock ? "Out of stock" : added.has(p.sku) ? "Added ✓" : "Add to order"}
            </button>
          </div>
        </article>
      ))}
    </div>
  );
}

function QuoteTable({ quote }: { quote: QuoteView }) {
  return (
    <>
      <ul className="lines">
        {quote.lines.map((l) => (
          <li key={l.sku}>
            <span className="qty">{l.quantity}×</span>
            <span className="line-name">{l.name}</span>
            <span className="amount">{l.lineTotal}</span>
          </li>
        ))}
      </ul>
      <dl className="totals">
        <div>
          <dt>Subtotal</dt>
          <dd>{quote.subtotal}</dd>
        </div>
        {quote.discount && (
          <div className="discount">
            <dt>
              Discount ({quote.discount.code}, {quote.discount.percentOff}%)
            </dt>
            <dd>−{quote.discount.amount}</dd>
          </div>
        )}
        <div>
          <dt>Delivery{quote.deliveryZone && ` (${quote.deliveryZone})`}</dt>
          <dd>{quote.deliveryFee ?? "Depends on area"}</dd>
        </div>
        <div className="grand">
          <dt>Total</dt>
          <dd>{quote.total}</dd>
        </div>
      </dl>
    </>
  );
}

export function UiCard({ ui, onAdd, busy }: { ui: UiPayload; onAdd: (p: ProductCard) => void; busy: boolean }) {
  if (ui.type === "products") return <ProductCards products={ui.products} onAdd={onAdd} disabled={busy} />;
  if (ui.type === "quote")
    return (
      <section className="summary-card">
        <header>🧾 Order summary</header>
        <QuoteTable quote={ui.quote} />
        <p className="muted">Payment: cash on delivery</p>
      </section>
    );
  const a = ui.shipTo;
  return (
    <section className="summary-card order-card">
      <header>
        <span className="check" aria-hidden>
          ✓
        </span>
        Order placed
      </header>
      <p className="order-number">
        Order number <strong>{ui.orderNumber}</strong>
      </p>
      <QuoteTable quote={ui.quote} />
      <div className="ship-to">
        <span className="muted">Deliver to</span>
        <p>
          {ui.customerName} · {ui.phone}
          <br />
          {[a.line1, a.area, a.city].filter(Boolean).join(", ")}
        </p>
      </div>
      <p className="muted">Cash on delivery · Our team will call you to confirm.</p>
    </section>
  );
}
