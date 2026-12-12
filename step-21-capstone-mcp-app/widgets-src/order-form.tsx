import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";

/** MCP content blocks are a union (text, image, …); read the first text block. */
function resultText(
  result: { content?: readonly { type: string; text?: string }[] } | null | undefined,
): string {
  const block = result?.content?.find((item) => item.type === "text");
  return block?.text ?? "{}";
}

interface OrderLine {
  productId: string;
  quantity: number;
}

interface PendingOrder {
  customerId: string;
  orderDate: string;
  items: OrderLine[];
}

// TODO: this component is getting big. Should probably split it out
// but it works for now.
function OrderForm() {
  const [customerId, setCustomerId] = useState("");
  const [orderDate, setOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [lineItems, setLineItems] = useState<OrderLine[]>([]);
  const [pending, setPending] = useState<PendingOrder | null>(null);
  // The server seals this token into the tool result's `_meta`, which the host
  // hands to this widget but not to the model, so only this form can confirm.
  const [confirmationToken, setConfirmationToken] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [statusType, setStatusType] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [submitting, setSubmitting] = useState(false);

  const { app, isConnected } = useApp({
    appInfo: { name: "OrderForm", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (a) => {
      a.ontoolresult = (result) => {
        try {
          const data = JSON.parse(resultText(result));
          const meta = (result as { _meta?: Record<string, unknown> } | undefined)?._meta;
          const issuedToken =
            typeof meta?.confirmationToken === "string" ? meta.confirmationToken : null;
          if (data.error) {
            setStatus(data.message || data.error);
            setStatusType("error");
            return;
          }
          if (data.status === "confirmation_required" && data.order) {
            const order = data.order;
            const items: OrderLine[] = (order.items ?? []).map((it: { productId: string; quantity: number }) => ({
              productId: it.productId,
              quantity: it.quantity,
            }));
            setCustomerId(order.customerId ?? "");
            setOrderDate(String(order.orderDate ?? "").slice(0, 10));
            if (items.length > 0 && issuedToken) {
              setConfirmationToken(issuedToken);
              setPending({
                customerId: order.customerId,
                orderDate: String(order.orderDate).slice(0, 10),
                items,
              });
              setStatus("Review the order below, then click Confirm. Nothing is saved yet.");
              setStatusType("idle");
            } else {
              setPending(null);
              setConfirmationToken(null);
              setStatus(
                "This client did not pass the server's confirmation token to the form, so the order cannot be confirmed here.",
              );
              setStatusType("error");
            }
          }
        } catch {
          // ignore parse errors
        }
      };
    },
  });

  const addLine = () => {
    if (!productId.trim() || quantity < 1) return;
    setLineItems((prev) => [...prev, { productId: productId.trim(), quantity }]);
    setProductId("");
    setQuantity(1);
  };

  const removeLine = (index: number) => {
    setLineItems((prev) => prev.filter((_, i) => i !== index));
  };

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    const allItems = lineItems.length > 0 ? lineItems : (productId.trim() ? [{ productId: productId.trim(), quantity }] : []);
    if (!customerId.trim() || !orderDate || allItems.length === 0) {
      setStatus("Please fill in all fields with at least one valid item.");
      setStatusType("error");
      return;
    }
    if (!app) {
      setStatus("Connecting to the server...");
      setStatusType("error");
      return;
    }

    // Validating here (rather than only in the browser) is what makes the
    // server issue the confirmation token, bound to these exact values.
    setSubmitting(true);
    setStatus("Checking the order...");
    setStatusType("loading");
    try {
      const result = await app.callServerTool({
        name: "create_purchase_order",
        arguments: {
          customerId: customerId.trim(),
          orderDate,
          items: allItems,
        },
      });
      const data = JSON.parse(resultText(result));
      const meta = (result as { _meta?: Record<string, unknown> } | undefined)?._meta;
      const issuedToken =
        typeof meta?.confirmationToken === "string" ? meta.confirmationToken : null;

      if (data.error) {
        setStatus(data.message || data.error);
        setStatusType("error");
        return;
      }
      if (data.status !== "confirmation_required" || !issuedToken) {
        setStatus(
          "This client did not pass the server's confirmation token to the form, so the order cannot be confirmed here.",
        );
        setStatusType("error");
        return;
      }

      const order = data.order;
      const items: OrderLine[] = (order?.items ?? allItems).map((it: { productId: string; quantity: number }) => ({
        productId: it.productId,
        quantity: it.quantity,
      }));

      setConfirmationToken(issuedToken);
      setPending({
        customerId: order?.customerId ?? customerId.trim(),
        orderDate: String(order?.orderDate ?? orderDate).slice(0, 10),
        items,
      });
      setStatus("Review the order below, then click Confirm. Nothing is saved yet.");
      setStatusType("idle");
    } catch (err) {
      setStatus("Failed: " + (err instanceof Error ? err.message : String(err)));
      setStatusType("error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirm = async () => {
    if (!pending || !app || !confirmationToken) return;
    setSubmitting(true);
    setStatus("Creating order...");
    setStatusType("loading");
    try {
      const result = await app.callServerTool({
        name: "create_purchase_order",
        arguments: {
          customerId: pending.customerId,
          orderDate: pending.orderDate,
          items: pending.items,
          // Only this widget received the token, so only this widget can write.
          confirmationToken,
        },
      });
      const text = resultText(result);
      let data: { status?: string; error?: string; message?: string; orderId?: string };
      try {
        data = JSON.parse(text) as { status?: string; error?: string; message?: string; orderId?: string };
      } catch {
        data = { message: text };
      }
      if (data.error) {
        setStatus(data.message || data.error);
        setStatusType("error");
        // Clear token on failure so a fresh review is required.
        setConfirmationToken(null);
        setPending(null);
      } else if (data.status === "created") {
        setStatus(`Order created successfully! (${data.orderId})`);
        setStatusType("success");
        setCustomerId("");
        setOrderDate(new Date().toISOString().slice(0, 10));
        setProductId("");
        setQuantity(1);
        setLineItems([]);
        setPending(null);
        setConfirmationToken(null);
      } else {
        setStatus(data.message || "Unexpected response from server.");
        setStatusType("error");
        // Clear token on unexpected response.
        setConfirmationToken(null);
        setPending(null);
      }
    } catch (err) {
      setStatus("Failed: " + (err instanceof Error ? err.message : String(err)));
      setStatusType("error");
      // Clear token on error so a fresh review is required.
      setConfirmationToken(null);
      setPending(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    setPending(null);
    setConfirmationToken(null);
    setStatus("Order cancelled.");
    setStatusType("idle");
  };

  return (
    <div>
      <form onSubmit={handleReview}>
        <label>Customer ID</label>
        <input
          value={customerId}
          onChange={(e) => setCustomerId(e.target.value)}
          required
          placeholder="e.g. CUST-001"
        />
        <label>Order Date</label>
        <input
          type="date"
          value={orderDate}
          onChange={(e) => setOrderDate(e.target.value)}
          required
        />
        <label>Product ID</label>
        <input
          value={productId}
          onChange={(e) => setProductId(e.target.value)}
          placeholder="e.g. PROD-001"
        />
        <label>Quantity</label>
        <input
          type="number"
          min={1}
          value={quantity}
          onChange={(e) => setQuantity(parseInt(e.target.value, 10) || 1)}
        />
        <button type="button" onClick={addLine} disabled={submitting}>
          Add Item
        </button>
        {lineItems.length > 0 && (
          <ul>
            {lineItems.map((item, i) => (
              <li key={i}>
                {item.productId} x {item.quantity}
                <button type="button" onClick={() => removeLine(i)} style={{ marginLeft: 8 }}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="submit" disabled={submitting}>
          Review Order
        </button>
      </form>

      {pending && (
        <div className="review">
          <p><strong>Review your order before submitting:</strong></p>
          <p>Customer: {pending.customerId}</p>
          <p>Date: {pending.orderDate}</p>
          {pending.items.map((item, i) => (
            <p key={i}>Product: {item.productId} — Quantity: {item.quantity}</p>
          ))}
          <button onClick={handleConfirm} disabled={submitting}>
            Confirm &amp; Create Order
          </button>
          <button onClick={handleCancel} disabled={submitting} style={{ marginLeft: 8 }}>
            Cancel
          </button>
        </div>
      )}

      {status && (
        <div className={`status ${statusType === "error" ? "error" : statusType === "success" ? "success" : ""}`}>
          {status}
        </div>
      )}
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(<OrderForm />);