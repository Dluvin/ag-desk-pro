import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { prisma } from "@/lib/prisma";
import { backfillOnsiteFromRevealHistory } from "@/lib/onsite-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 800;

const STATUS_FILE = "/data/backfill-onsite-status.json";

type StatusPayload = {
  state: "running" | "done" | "error";
  startedAt: string;
  finishedAt?: string;
  sinceDays: number;
  organizationId?: string;
  result?: unknown;
  error?: string;
};

function authorized(request: Request) {
  const secret = process.env.INTERNAL_JOB_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const query = new URL(request.url).searchParams.get("secret") || "";
  return bearer === secret || query === secret;
}

async function writeStatus(payload: StatusPayload) {
  try {
    await fs.mkdir(path.dirname(STATUS_FILE), { recursive: true });
    await fs.writeFile(STATUS_FILE, JSON.stringify(payload, null, 2), "utf8");
  } catch (error) {
    console.error("backfill-onsite status write failed", error);
  }
}

async function readStatus(): Promise<StatusPayload | null> {
  try {
    const raw = await fs.readFile(STATUS_FILE, "utf8");
    return JSON.parse(raw) as StatusPayload;
  } catch {
    return null;
  }
}

async function runBackfill(sinceDays: number) {
  const startedAt = new Date().toISOString();
  const org = await prisma.organization.findFirst({
    where: {
      OR: [
        { slug: "heartland-irrigation" },
        { name: { contains: "Heartland" } },
        { name: { contains: "American Irrigation" } },
      ],
    },
    select: { id: true, name: true },
  });
  if (!org) {
    await writeStatus({
      state: "error",
      startedAt,
      finishedAt: new Date().toISOString(),
      sinceDays,
      error: "Heartland / American Irrigation org not found.",
    });
    return;
  }

  await writeStatus({
    state: "running",
    startedAt,
    sinceDays,
    organizationId: org.id,
  });

  try {
    const result = await backfillOnsiteFromRevealHistory(org.id, {
      sinceDays,
      concurrency: 2,
    });
    await writeStatus({
      state: "done",
      startedAt,
      finishedAt: new Date().toISOString(),
      sinceDays,
      organizationId: org.id,
      result,
    });
    console.log("backfill-onsite done", org.name, result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Reveal history backfill failed.";
    await writeStatus({
      state: "error",
      startedAt,
      finishedAt: new Date().toISOString(),
      sinceDays,
      organizationId: org.id,
      error: message,
    });
    console.error("backfill-onsite failed", message);
  }
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const status = await readStatus();
  return NextResponse.json(status ?? { state: "idle" });
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const existing = await readStatus();
  if (existing?.state === "running") {
    return NextResponse.json(
      { ok: false, message: "Backfill already running.", status: existing },
      { status: 409 },
    );
  }

  let sinceDays = 90;
  try {
    const body = (await request.json().catch(() => null)) as { sinceDays?: number } | null;
    if (body?.sinceDays != null) sinceDays = Number(body.sinceDays);
  } catch {
    // ignore body parse errors; use default
  }
  const urlDays = Number(new URL(request.url).searchParams.get("days") || "");
  if (Number.isFinite(urlDays) && urlDays >= 1) sinceDays = urlDays;
  if (!Number.isFinite(sinceDays) || sinceDays < 1 || sinceDays > 365) {
    return NextResponse.json({ error: "sinceDays must be 1–365." }, { status: 400 });
  }
  sinceDays = Math.round(sinceDays);

  void runBackfill(sinceDays);

  return NextResponse.json({
    ok: true,
    message: `Backfill started for last ${sinceDays} days. Poll GET for status.`,
    sinceDays,
  });
}
