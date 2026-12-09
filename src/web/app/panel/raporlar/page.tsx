import type { PanelQuery } from "../record-links";
import { Reports } from "./reports";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<PanelQuery> }) {
  return <Reports query={await searchParams} />;
}
