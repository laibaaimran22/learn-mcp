import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";

interface KpiData {
  label?: string;
  value?: number | string;
  trend?: string;
  [key: string]: unknown;
}

function resultText(result: { content?: readonly { type: string; text?: string }[] } | null | undefined): string {
  const block = result?.content?.find((item) => item.type === "text");
  return block?.text ?? "{}";
}

function KpiCard() {
  const [data, setData] = useState<KpiData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { isConnected } = useApp({
    appInfo: { name: "KpiCard", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (a) => {
      a.ontoolresult = (result) => {
        try {
          setData(JSON.parse(resultText(result)));
          setError(null);
        } catch {
          setError("Could not parse result.");
        }
      };
    },
  });

  if (error) return <p className="empty">{error}</p>;
  if (!isConnected) return <p className="empty">Connecting...</p>;
  if (!data) return <p className="empty">No data.</p>;

  return (
    <div className="kpi">
      <div className="label">{data.label ?? "Metric"}</div>
      <div className="value">{String(data.value ?? "—")}</div>
      {data.trend ? <div className="trend">{data.trend}</div> : null}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<KpiCard />);
