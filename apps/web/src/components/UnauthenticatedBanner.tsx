import React from "react";
import { Link } from "react-router-dom";

export function UnauthenticatedBanner({ onGoSettings }: { onGoSettings?: () => void }) {
  return (
    <div className="rounded-xl border border-status-warn-border bg-status-warn-bg px-4 py-3 text-[13px] text-status-warn">
      <strong className="font-medium">Sign in required:</strong> Authenticate an operator session under{" "}
      <Link to="/settings" onClick={onGoSettings} className="underline font-medium">
        Settings
      </Link>{" "}
      to view protected Control Plane queues, review diffs, and issue signed human approvals.
    </div>
  );
}
