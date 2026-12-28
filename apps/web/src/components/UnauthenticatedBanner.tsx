import React from "react";
import { Link } from "react-router-dom";

export function UnauthenticatedBanner({ onGoSettings }: { onGoSettings?: () => void }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <strong>Sign in required:</strong> Authenticate an operator session under{" "}
      <Link to="/settings" onClick={onGoSettings} className="underline font-semibold">
        Settings
      </Link>{" "}
      to view protected Control Plane queues, review diffs, and issue signed human approvals.
    </div>
  );
}
