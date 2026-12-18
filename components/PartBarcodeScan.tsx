"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { addTicketPartAction } from "@/lib/actions";
import { useT } from "@/components/I18nProvider";

type CatalogOption = {
  id: string;
  name: string;
  sku: string | null;
  price: number | null;
};

type ScanStatus =
  | { kind: "idle" }
  | { kind: "permission" }
  | { kind: "scanning" }
  | { kind: "lookup"; sku: string }
  | { kind: "adding"; name: string; sku: string }
  | { kind: "notFound"; sku: string }
  | { kind: "empty" }
  | { kind: "error"; message: string };

type BarcodeDetectorLike = {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue: string }>>;
};

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  if (typeof window === "undefined") return null;
  const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  return typeof ctor === "function" ? ctor : null;
}

async function lookupExactSku(sku: string): Promise<{ total: number; part: CatalogOption | null }> {
  const params = new URLSearchParams({ sku });
  const response = await fetch(`/api/catalog-parts?${params}`);
  if (!response.ok) {
    throw new Error("Could not look up that SKU.");
  }
  const data = (await response.json()) as { total: number; parts: CatalogOption[] };
  return { total: data.total, part: data.parts[0] ?? null };
}

function isNextRedirect(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string" &&
    String((error as { digest: string }).digest).startsWith("NEXT_REDIRECT")
  );
}

export function PartBarcodeScan({ ticketId }: { ticketId: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [status, setStatus] = useState<ScanStatus>({ kind: "idle" });
  const [manualSku, setManualSku] = useState("");
  const [pending, startTransition] = useTransition();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<BarcodeDetectorLike | null>(null);
  const lockedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const lastRawRef = useRef("");
  const aliveRef = useRef(false);

  useEffect(() => {
    setSupported(Boolean(getBarcodeDetectorCtor() && navigator.mediaDevices?.getUserMedia));
  }, []);

  function clearTimer() {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function stopCamera() {
    clearTimer();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    detectorRef.current = null;
  }

  function scheduleDetect(delayMs = 180) {
    clearTimer();
    if (!aliveRef.current || lockedRef.current) return;
    timerRef.current = window.setTimeout(() => {
      void runDetect();
    }, delayMs);
  }

  async function runDetect() {
    if (!aliveRef.current || lockedRef.current) return;
    const video = videoRef.current;
    const detector = detectorRef.current;
    if (!video || !detector || video.readyState < 2) {
      scheduleDetect(120);
      return;
    }
    try {
      const codes = await detector.detect(video);
      if (!aliveRef.current || lockedRef.current) return;
      const raw = codes[0]?.rawValue?.trim() ?? "";
      if (!raw || raw === lastRawRef.current) {
        scheduleDetect(180);
        return;
      }
      lastRawRef.current = raw;
      await resolveSku(raw, true);
    } catch {
      if (aliveRef.current && !lockedRef.current) scheduleDetect(250);
    }
  }

  async function startLiveScan() {
    const Ctor = getBarcodeDetectorCtor();
    if (!Ctor) {
      setStatus({ kind: "error", message: t("catalog.scanUnsupported") });
      return;
    }
    try {
      detectorRef.current = new Ctor({
        formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "codabar", "itf", "qr_code"],
      });
    } catch {
      detectorRef.current = new Ctor();
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      if (!aliveRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      let video = videoRef.current;
      for (let i = 0; !video && i < 30 && aliveRef.current; i += 1) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        video = videoRef.current;
      }
      if (!video || !aliveRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        return;
      }
      video.srcObject = stream;
      await video.play();
      if (!aliveRef.current) return;
      setStatus({ kind: "scanning" });
      scheduleDetect(100);
    } catch {
      if (aliveRef.current) {
        setStatus({ kind: "error", message: t("catalog.scanCameraDenied") });
      }
    }
  }

  function closeScanner() {
    aliveRef.current = false;
    stopCamera();
    lockedRef.current = false;
    setOpen(false);
    setStatus({ kind: "idle" });
    setManualSku("");
  }

  function resumeAfterFailure(message: string) {
    lockedRef.current = false;
    lastRawRef.current = "";
    setStatus({ kind: "error", message });
    if (aliveRef.current && supported === true && streamRef.current) {
      window.setTimeout(() => {
        if (!aliveRef.current || lockedRef.current) return;
        setStatus({ kind: "scanning" });
        scheduleDetect(400);
      }, 1200);
    }
  }

  function addPart(part: CatalogOption) {
    setStatus({ kind: "adding", name: part.name, sku: part.sku ?? "" });
    const formData = new FormData();
    formData.set("ticketId", ticketId);
    formData.set("catalogPartId", part.id);
    formData.set("quantity", "1");
    startTransition(async () => {
      try {
        const result = await addTicketPartAction(formData);
        if (result?.error) {
          resumeAfterFailure(result.error);
        }
      } catch (error) {
        if (isNextRedirect(error)) throw error;
        resumeAfterFailure(error instanceof Error ? error.message : t("catalog.scanAddFailed"));
      }
    });
  }

  async function resolveSku(sku: string, fromCamera: boolean) {
    const trimmed = sku.trim();
    if (!trimmed) {
      setStatus({ kind: "error", message: t("catalog.scanEnterSku") });
      return;
    }
    lockedRef.current = true;
    clearTimer();
    setStatus({ kind: "lookup", sku: trimmed });
    try {
      const { total, part } = await lookupExactSku(trimmed);
      if (total === 0) {
        setStatus({ kind: "empty" });
        lockedRef.current = false;
        return;
      }
      if (!part) {
        setStatus({ kind: "notFound", sku: trimmed });
        lockedRef.current = false;
        lastRawRef.current = "";
        if (fromCamera && aliveRef.current && supported === true) {
          window.setTimeout(() => {
            if (!aliveRef.current || lockedRef.current) return;
            setStatus({ kind: "scanning" });
            scheduleDetect(300);
          }, 900);
        }
        return;
      }
      addPart(part);
    } catch (error) {
      lockedRef.current = false;
      lastRawRef.current = "";
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : t("catalog.scanAddFailed"),
      });
      if (fromCamera && aliveRef.current && supported === true) {
        scheduleDetect(500);
      }
    }
  }

  function openScanner() {
    setStatus({ kind: "idle" });
    setManualSku("");
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") closeScanner();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (!open || supported !== true) return;

    aliveRef.current = true;
    lockedRef.current = false;
    lastRawRef.current = "";
    setStatus({ kind: "permission" });

    void startLiveScan();

    return () => {
      aliveRef.current = false;
      stopCamera();
    };
    // Camera lifecycle tied to dialog open + support only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, supported]);

  function submitManual(event: FormEvent) {
    event.preventDefault();
    void resolveSku(manualSku, false);
  }

  const busy = pending || status.kind === "lookup" || status.kind === "adding";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={openScanner}
          className="rounded-lg border border-emerald-800 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-950 hover:bg-emerald-100"
        >
          {t("catalog.scanBarcode")}
        </button>
        <p className="text-xs text-stone-500">{t("catalog.scanHint")}</p>
      </div>

      {open ? (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 p-4 sm:items-center">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="part-barcode-scan-title"
            className="w-full max-w-lg overflow-hidden rounded-xl border border-stone-200 bg-white shadow-lg"
          >
            <div className="flex items-start justify-between gap-3 border-b border-stone-200 px-4 py-3">
              <div>
                <h3 id="part-barcode-scan-title" className="font-display text-xl">
                  {t("catalog.scanBarcode")}
                </h3>
                <p className="mt-1 text-sm text-stone-600">{t("catalog.scanDialogHelp")}</p>
              </div>
              <button
                type="button"
                onClick={closeScanner}
                className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm font-semibold text-stone-800 hover:bg-stone-100"
              >
                {t("common.cancel")}
              </button>
            </div>

            <div className="space-y-3 p-4">
              {supported === true ? (
                <div className="relative overflow-hidden rounded-lg bg-stone-900">
                  <video
                    ref={videoRef}
                    className="aspect-[4/3] w-full object-cover"
                    playsInline
                    muted
                    autoPlay
                  />
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="h-2/5 w-4/5 rounded-lg border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
                  </div>
                </div>
              ) : null}

              {supported === false ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                  {t("catalog.scanUnsupported")}
                </p>
              ) : null}

              <StatusBanner status={status} busy={busy} />

              <form onSubmit={submitManual} className="space-y-2">
                <label className="block text-sm font-medium">
                  {supported === false ? t("catalog.scanManualLabel") : t("catalog.scanManualOptional")}
                  <input
                    value={manualSku}
                    onChange={(event) => setManualSku(event.target.value)}
                    placeholder={t("catalog.scanManualPlaceholder")}
                    autoComplete="off"
                    disabled={busy}
                    className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2"
                  />
                </label>
                <button
                  type="submit"
                  disabled={busy || !manualSku.trim()}
                  className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {t("catalog.scanAddBySku")}
                </button>
              </form>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function StatusBanner({ status, busy }: { status: ScanStatus; busy: boolean }) {
  const t = useT();
  if (status.kind === "permission") {
    return <p className="text-sm text-stone-600">{t("catalog.scanPermission")}</p>;
  }
  if (status.kind === "scanning") {
    return <p className="text-sm text-stone-600">{t("catalog.scanPoint")}</p>;
  }
  if (status.kind === "lookup") {
    return (
      <p className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-800">
        {t("catalog.scanLookingUp", { sku: status.sku })}
      </p>
    );
  }
  if (status.kind === "adding") {
    return (
      <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
        {t("catalog.scanAdding", { name: status.name, sku: status.sku })}
      </p>
    );
  }
  if (status.kind === "notFound") {
    return (
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        {t("catalog.scanNotFound", { sku: status.sku })}
      </p>
    );
  }
  if (status.kind === "empty") {
    return (
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        {t("catalog.emptyParts")}
      </p>
    );
  }
  if (status.kind === "error") {
    return (
      <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{status.message}</p>
    );
  }
  if (busy) {
    return <p className="text-sm text-stone-600">{t("catalog.scanWorking")}</p>;
  }
  return null;
}
