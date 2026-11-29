import { prisma } from "./prisma";
import { importCatalogPartBatch } from "./catalog-import";
import { importCatalogLaborBatch } from "./labor-import";
import { importCatalogEquipmentBatch } from "./equipment-import";
import type { ImportedPart } from "./quickbooks";

let schemaReady: Promise<void> | null = null;

export const CATALOG_ITEMS_JOB = "CATALOG_ITEMS";

export async function ensureQbItemSchema() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const cols = await prisma.$queryRawUnsafe<Array<{ name: string }>>("PRAGMA table_info(QbwcConfig)");
      const names = new Set(cols.map((col) => col.name));
      let altered = false;
      if (!names.has("itemsSyncedAt")) {
        await prisma.$executeRawUnsafe("ALTER TABLE QbwcConfig ADD COLUMN itemsSyncedAt DATETIME");
        altered = true;
      }
      if (!names.has("itemsIteratorId")) {
        await prisma.$executeRawUnsafe("ALTER TABLE QbwcConfig ADD COLUMN itemsIteratorId TEXT");
        altered = true;
      }
      if (!names.has("itemsSyncRequested")) {
        await prisma.$executeRawUnsafe(
          "ALTER TABLE QbwcConfig ADD COLUMN itemsSyncRequested BOOLEAN NOT NULL DEFAULT 0",
        );
        altered = true;
      }
      // Prisma may cache the pre-ALTER SQLite schema on the open connection.
      if (altered) {
        await prisma.$disconnect();
        await prisma.$connect();
      }
    })().catch((error) => {
      schemaReady = null;
      throw error;
    });
  }
  await schemaReady;
}

/**
 * QuickBooks Item list mapping for this shop:
 * - Inventory / assembly / non-inventory → Parts
 * - Service → Labor and Equipment (both are Service items in QB)
 */
export type QbCatalogBucket = "part" | "service" | "skip";

export type QbSyncedItem = ImportedPart & {
  listId: string;
  fullName: string;
  active: boolean;
  bucket: QbCatalogBucket;
};

function decodeXml(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function encodeXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function xmlText(xml: string, tag: string) {
  const match = xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "i"));
  return decodeXml(match?.[1]?.trim() ?? "");
}

function openAttrs(xml: string, tag: string) {
  return xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}\\b([^>]*)>`, "i"))?.[1] ?? "";
}

function attr(attrs: string, name: string) {
  return decodeXml(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(attrs)?.[1] ?? "");
}

function money(raw: string) {
  const text = String(raw || "").replace(/[$,\s]/g, "").trim();
  if (!text || text === "-") return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function boolActive(raw: string) {
  const v = raw.trim().toLowerCase();
  if (!v) return true;
  return v === "true" || v === "1";
}

/** Map QuickBooks item ret element → catalog bucket. */
export function bucketForItemRet(tag: string): QbCatalogBucket {
  const key = tag.replace(/^Item/i, "").replace(/Ret$/i, "").toLowerCase();
  if (
    key === "discount" ||
    key === "payment" ||
    key === "subtotal" ||
    key === "salestax" ||
    key === "salestaxgroup" ||
    key === "group"
  ) {
    return "skip";
  }
  // Labor and equipment are both Service items on the QB item list.
  if (key === "service") return "service";
  if (
    key === "inventory" ||
    key === "inventoryassembly" ||
    key === "noninventory" ||
    key === ""
  ) {
    return "part";
  }
  // Other charge / fixed asset stay out of parts; treat like billable services.
  if (key === "othercharge" || key === "fixedasset") return "service";
  return "part";
}

function itemTypeLabel(tag: string) {
  const key = tag.replace(/^Item/i, "").replace(/Ret$/i, "");
  if (key === "InventoryAssembly") return "Inventory Assembly";
  if (key === "NonInventory") return "NonInventory";
  if (key === "OtherCharge") return "Other Charge";
  if (key === "FixedAsset") return "Fixed Asset";
  return key || "Item";
}

function salesBlock(xml: string) {
  return (
    xml.match(/<(?:[\w-]+:)?SalesAndPurchase\b[\s\S]*?<\/(?:[\w-]+:)?SalesAndPurchase>/i)?.[0] ||
    xml.match(/<(?:[\w-]+:)?SalesOrPurchase\b[\s\S]*?<\/(?:[\w-]+:)?SalesOrPurchase>/i)?.[0] ||
    ""
  );
}

function parseOneItemRet(block: string, tag: string): QbSyncedItem | null {
  const listId = xmlText(block, "ListID");
  const name = xmlText(block, "Name");
  if (!listId || !name) return null;
  const bucket = bucketForItemRet(tag);
  if (bucket === "skip") return null;

  const fullName = xmlText(block, "FullName") || name;
  const sales = salesBlock(block);
  const description =
    xmlText(block, "SalesDesc") ||
    xmlText(sales, "Desc") ||
    xmlText(block, "PurchaseDesc") ||
    null;
  const price =
    money(xmlText(block, "SalesPrice")) ??
    money(xmlText(sales, "Price")) ??
    money(xmlText(sales, "Rate")) ??
    null;
  const cost = money(xmlText(block, "PurchaseCost"));
  const quantityOnHand = money(xmlText(block, "QuantityOnHand"));
  const sku =
    xmlText(block, "ManufacturerPartNumber") ||
    xmlText(block, "BarCodeValue") ||
    null;

  return {
    listId,
    fullName,
    name: fullName.includes(":") ? fullName : name,
    sku: sku || null,
    description: description || null,
    itemType: itemTypeLabel(tag),
    price,
    cost,
    quantityOnHand: bucket === "part" ? quantityOnHand : null,
    active: boolActive(xmlText(block, "IsActive")),
    bucket,
  };
}

export function isItemCatalogQueryResponse(xml: string) {
  return /<(?:[\w-]+:)?ItemQueryRs\b/i.test(xml) && /iterator/i.test(openAttrs(xml, "ItemQueryRs") + xml.slice(0, 400));
}

/** True for full catalog sync responses (iterator) or any ItemQueryRs used by catalog job. */
export function isCatalogItemQueryResponse(xml: string) {
  return /<(?:[\w-]+:)?ItemQueryRs\b/i.test(xml);
}

export function itemCatalogQueryXml(iteratorId: string, major: string, minor: string) {
  // Match the Web Connector's reported qbXML version (log showed 18.0).
  const maj = Number.parseInt(major, 10);
  const min = Number.parseInt(minor, 10);
  const version =
    !Number.isFinite(maj) || maj < 8
      ? "13.0"
      : `${maj}.${Number.isFinite(min) ? min : 0}`;

  // Full Item*Ret (no IncludeRetElement) so Service SalesOrPurchase rates come through.
  // MaxReturned on both Start and Continue — QB Desktop expects it on iterator pages.
  const body = iteratorId
    ? [
        `<ItemQueryRq requestID="catalog-items" iterator="Continue" iteratorID="${encodeXml(iteratorId)}">`,
        `<MaxReturned>100</MaxReturned>`,
        `</ItemQueryRq>`,
      ].join("\r\n")
    : [
        `<ItemQueryRq requestID="catalog-items" iterator="Start">`,
        `<MaxReturned>100</MaxReturned>`,
        `<ActiveStatus>ActiveOnly</ActiveStatus>`,
        `</ItemQueryRq>`,
      ].join("\r\n");

  return [
    `<?xml version="1.0"?>`,
    `<?qbxml version="${version}"?>`,
    `<QBXML>`,
    `<QBXMLMsgsRq onError="stopOnError">`,
    body,
    `</QBXMLMsgsRq>`,
    `</QBXML>`,
  ].join("\r\n");
}

export function parseItemCatalogQuery(xml: string) {
  const attrs = openAttrs(xml, "ItemQueryRs");
  const remainingRaw = attr(attrs, "iteratorRemainingCount");
  const remaining = remainingRaw ? Number(remainingRaw) : 0;
  const seen = new Set<string>();
  const rows: QbSyncedItem[] = [];
  const retBlocks =
    xml.match(/<(?:[\w-]+:)?Item[A-Za-z]+Ret\b[\s\S]*?<\/(?:[\w-]+:)?Item[A-Za-z]+Ret>/gi) ?? [];
  for (const block of retBlocks) {
    const tag = block.match(/<(?:[\w-]+:)?(Item[A-Za-z]+Ret)\b/i)?.[1] ?? "ItemRet";
    const row = parseOneItemRet(block, tag);
    if (!row || seen.has(row.listId)) continue;
    seen.add(row.listId);
    rows.push(row);
  }
  return {
    code: attr(attrs, "statusCode"),
    message: attr(attrs, "statusMessage"),
    remaining: Number.isFinite(remaining) ? remaining : 0,
    iteratorId: attr(attrs, "iteratorID"),
    rows,
  };
}

export async function saveQbCatalogPage(organizationId: string, rows: QbSyncedItem[]) {
  const parts = rows.filter((row) => row.bucket === "part" && row.active);
  // Same QB Service items feed both labor and equipment catalogs.
  const services = rows
    .filter((row) => row.bucket === "service" && row.active)
    .map((row) => ({ ...row, itemType: row.itemType || "Service" }));

  const [partStats, laborStats, equipmentStats] = await Promise.all([
    importCatalogPartBatch(organizationId, parts),
    importCatalogLaborBatch(organizationId, services),
    importCatalogEquipmentBatch(organizationId, services),
  ]);

  return {
    parts: partStats,
    labor: laborStats,
    equipment: equipmentStats,
    received: rows.length,
  };
}

export async function requestQbCatalogSync(organizationId: string) {
  await ensureQbItemSchema();
  await prisma.qbwcConfig.update({
    where: { organizationId },
    data: {
      itemsSyncRequested: true,
      itemsIteratorId: null,
      lastError: null,
    },
  });
}

export async function catalogSyncStatus(organizationId: string) {
  await ensureQbItemSchema();
  const config = await prisma.qbwcConfig.findFirst({
    where: { organizationId },
    select: {
      itemsSyncedAt: true,
      itemsSyncRequested: true,
      itemsIteratorId: true,
      lastError: true,
      passwordHash: true,
    },
  });
  const [parts, labor, equipment] = await Promise.all([
    prisma.catalogPart.count({ where: { organizationId, source: "QUICKBOOKS" } }),
    prisma.catalogLabor.count({ where: { organizationId, source: "QUICKBOOKS" } }),
    prisma.catalogEquipment.count({ where: { organizationId, source: "QUICKBOOKS" } }),
  ]);
  return {
    ready: Boolean(config?.passwordHash),
    itemsSyncedAt: config?.itemsSyncedAt ?? null,
    itemsSyncRequested: Boolean(config?.itemsSyncRequested || config?.itemsIteratorId),
    lastError: config?.lastError ?? null,
    counts: { parts, labor, equipment },
  };
}
