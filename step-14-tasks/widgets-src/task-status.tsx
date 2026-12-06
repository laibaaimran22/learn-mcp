import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useApp } from "@modelcontextprotocol/ext-apps/react";

function TaskStatus() {
  const [status, setStatus] = useState<string>("idle");
  const [message, setMessage] = useState<string>("");

  const { isConnected } = useApp({
    appInfo: { name: "TaskStatus", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (a) => {
      a.ontoolresult = (result) => {
        try {
          const text = result?.content?.find((c: { type: string }) => c.type === "text")?.text ?? "{}";
          const data = JSON.parse(text);
          setStatus(data.status ?? "working");
          setMessage(data.message ?? JSON.stringify(data));
        } catch {
          setMessage("Could not parse result.");
        }
      };
    },
  });

  if (!isConnected) return <p>Connecting...</p>;
  return (
    <div>
      <div className="status">Status: {status}</div>
      {message && <div className="report">{message}</div>}
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(<TaskStatus />);