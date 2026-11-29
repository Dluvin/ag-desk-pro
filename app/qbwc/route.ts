import { NextRequest, NextResponse } from "next/server";
import { handleQbwcSoap, qbwcWsdl } from "@/lib/qbwc-soap";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** Allow long catalog pages / iterator loops without the platform cutting the socket. */
export const maxDuration = 60;

function serviceUrl(request: NextRequest) {
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || "localhost:3002";
  const proto = request.headers.get("x-forwarded-proto") || (host.includes("localhost") ? "http" : "https");
  return `${proto}://${host}/qbwc`;
}

function xmlResponse(body: string, contentType: string) {
  return new NextResponse(body, {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": "no-store",
    },
  });
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  if (url.searchParams.has("wsdl") || url.pathname.endsWith(".wsdl")) {
    return xmlResponse(qbwcWsdl(serviceUrl(request)), "text/xml; charset=utf-8");
  }
  return new NextResponse("QuickBooks Web Connector service for AGDESKPRO.", {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const xml = await request.text();
    const soapAction = request.headers.get("soapaction") || request.headers.get("SOAPAction") || "";
    const body = await handleQbwcSoap(xml, soapAction);
    return xmlResponse(body, "text/xml; charset=utf-8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[qbwc] route POST", message);
    // Still return SOAP so QBWC does not see a raw TCP close (QBWC1041).
    const fault = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://developer.intuit.com/"><soap:Body><getLastErrorResponse><getLastErrorResult>${message
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .slice(0, 500)}</getLastErrorResult></getLastErrorResponse></soap:Body></soap:Envelope>`;
    return xmlResponse(fault, "text/xml; charset=utf-8");
  }
}
