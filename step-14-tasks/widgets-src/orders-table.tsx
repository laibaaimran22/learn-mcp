import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";

interface Order {
  [key: string]: unknown;
}

/** MCP content blocks are a union (text, image, …); read the first text block. */
function resultText(
  result: { content?: readonly { type: string; text?: string }[] } | null | undefined,
): string {
  const block = result?.content?.find((item) => item.type === "text");
  return block?.text ?? "{}";
}

function OrdersTable() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [summary, setSummary] = useState<string>("");
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { app, isConnected } = useApp({
    appInfo: { name: "OrdersTable", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (a) => {
      a.ontoolresult = (result) => {
        try {
          const data = JSON.parse(resultText(result));
          setOrders(data.orders || data.rows || []);
          setSummary(data.summary || "");
          setHasMore(!!data.hasMore);
          setError(null);
        } catch {
          setError("Could not parse result.");
        }
      };
    },
  });

  if (error) {
    return <p className="empty">{error}</p>;
  }

  if (!isConnected) {
    return <p className="empty">Connecting...</p>;
  }

  if (orders.length === 0) {
    return <p className="empty">No orders found.</p>;
  }

  const keys = Object.keys(orders[0]);

  return (
    <div>
      <table>
        <thead>
          <tr>
            {keys.map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {orders.map((row, i) => (
            <tr key={i}>
              {keys.map((k) => (
                <td key={k}>{String(row[k] ?? "")}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {summary && <p className="summary">{summary}</p>}
      {hasMore && <p className="summary">More results available.</p>}
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(<OrdersTable />);