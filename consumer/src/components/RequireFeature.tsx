import { JSX } from "react";
import { Navigate } from "react-router-dom";
import { usePlanFeatures } from "../hooks/usePlanFeatures";
import CenterLoader from "./CenterLoader";

/**
 * Shows the page only when the shop's plan has the feature (or any one of several); otherwise sends the user home. Presentation only: the
 * server checks the feature again on every request. Put it inside `RequirePermission`.
 */
export default function RequireFeature({
  children,
  feature,
}: {
  children: JSX.Element;
  feature: string | string[];
}) {
  const { hasFeature, isLoading } = usePlanFeatures();
  if (isLoading) return <CenterLoader />;
  if (![feature].flat().some((key) => hasFeature(key))) {
    return <Navigate to="/" replace />;
  }
  return children;
}
