import { PlatformPanel, type PlatformSection } from "@/components/platform/platform-panel";

const sections = new Set<PlatformSection>(["overview", "stores", "plans", "billing", "operations", "support"]);

export default async function PlatformPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const requested = typeof query.section === "string" && sections.has(query.section as PlatformSection)
    ? query.section as PlatformSection
    : "overview";
  return <PlatformPanel initialSection={requested} />;
}
