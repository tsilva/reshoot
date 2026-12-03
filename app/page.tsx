import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { StudioPage } from "@/components/StudioPage";
import { probeNeonTls } from "@/lib/db/connection";
import { PROJECT_ID_PATTERN, projectPath } from "@/lib/projects/routes";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ project?: string | string[]; wallet?: string | string[] }> }) {
  if ((await headers()).get("x-neon-tls-test") === "reshoot-hybrid-probe") {
    await probeNeonTls();
  }
  const { project, wallet } = await searchParams;
  if (project !== undefined) {
    if (typeof project !== "string" || !PROJECT_ID_PATTERN.test(project)) notFound();
    redirect(projectPath(project) + (wallet === "open" ? "?wallet=open" : ""));
  }

  return <StudioPage walletOpen={wallet === "open"} />;
}
